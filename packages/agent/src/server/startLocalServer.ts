import { spawn, exec, type ChildProcess } from "node:child_process";
import net from "node:net";
import { detectAppStartPlan, type AppStartPlan } from "./detectAppKind.js";

const PORT_RANGE_START = 39_100;
const PORT_RANGE_END = 39_200;
const START_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 500;

export interface LocalServer {
  baseUrl: string;
  stop(): Promise<void>;
}

/**
 * Starts the target app on a port this process picked and verified was free
 * *before* spawning anything — the strongest guard against the port-collision
 * class of bug (a stray already-running dev server silently answering on the
 * chosen port instead of the app we meant to test).
 *
 * How to start the app (npm script vs Python/FastAPI, build-first or not) is
 * entirely detectAppKind.ts's job — this function only owns what's the same
 * regardless of ecosystem: port selection, health-checking, and guaranteed
 * cleanup. No install step for either ecosystem — requires node_modules or a
 * venv to already exist; too slow and too risky to install unattended.
 */
export async function startLocalServer(repoRoot: string): Promise<LocalServer> {
  const plan = await detectAppStartPlan(repoRoot);
  const port = await findFreePort();

  if (plan.kind === "node" && plan.buildFirst) {
    const buildOk = await runToCompletion("npm", ["run", "build"], repoRoot);
    if (!buildOk) {
      throw new Error(`"npm run build" failed in ${repoRoot} — fix the build before running --agent-test.`);
    }
  }

  const child = spawnServer(plan, repoRoot, port);

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitForHealthy(baseUrl, () => exited);
  } catch (err) {
    await killProcessTree(child);
    throw err;
  }

  return {
    baseUrl,
    async stop() {
      if (exited) return;
      await killProcessTree(child);
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(resolve, 5_000);
      });
    },
  };
}

function spawnServer(plan: AppStartPlan, repoRoot: string, port: number): ChildProcess {
  if (plan.kind === "node") {
    return spawn("npm", ["run", plan.script], {
      cwd: repoRoot,
      env: { ...process.env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
      // npm run <script> spawns the real server as a further child of npm
      // itself — killing just the npm process leaves that real server
      // orphaned and listening. detached:true gives the whole tree its own
      // process group on POSIX so killProcessTree can take it out in one
      // shot; on Windows, taskkill's /T (tree) flag does the equivalent.
      detached: process.platform !== "win32",
    });
  }

  // python-fastapi — deliberately no --reload, ever: uvicorn's reload flag
  // forks a file-watcher subprocess, which is exactly the orphaned-process
  // bug class already found and fixed for the Node path (see killProcessTree
  // below). The same discipline applies to any future Python framework
  // adapter (Django's --noreload, Flask without FLASK_DEBUG).
  return spawn(plan.pythonExecutable, ["-m", "uvicorn", plan.moduleApp, "--host", "127.0.0.1", "--port", String(port)], {
    cwd: plan.cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * Cross-platform "kill the whole process tree", not just the immediate
 * child. Verified necessary by dogfooding: on Windows, child.kill() on a
 * shell:true-spawned npm process only kills the cmd.exe wrapper, leaving the
 * actual server running and orphaned — which also kept the parent Node
 * process's event loop alive indefinitely.
 */
function killProcessTree(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.pid === undefined) {
      resolve();
      return;
    }
    if (process.platform === "win32") {
      exec(`taskkill /pid ${child.pid} /T /F`, () => resolve());
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL"); // group kill failed — at least take out the direct child
      }
      resolve();
    }
  });
}

function runToCompletion(command: string, args: string[], cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      stdio: "ignore",
      shell: process.platform === "win32",
    });
    child.once("exit", (code) => resolve(code === 0));
    child.once("error", () => resolve(false));
  });
}

export async function findFreePort(): Promise<number> {
  for (let port = PORT_RANGE_START; port <= PORT_RANGE_END; port++) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free port found in range ${PORT_RANGE_START}-${PORT_RANGE_END}`);
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => {
      probe.close(() => resolve(true));
    });
    probe.listen(port, "127.0.0.1");
  });
}

async function waitForHealthy(baseUrl: string, hasExited: () => boolean): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (hasExited()) {
      throw new Error(`Server process exited before becoming ready (${baseUrl}).`);
    }
    try {
      const res = await fetch(baseUrl, { signal: AbortSignal.timeout(2_000) });
      // The port was verified free before we spawned anything, so any
      // response here means our own process bound it and is serving.
      if (res.status > 0) return;
    } catch {
      // not ready yet
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out waiting for local server to become ready at ${baseUrl}.`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
