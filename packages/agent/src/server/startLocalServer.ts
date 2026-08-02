import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";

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
 * v1 scope: npm/Next.js only, requires node_modules already installed. No
 * `npm install` step — too slow and too risky to run unattended.
 */
export async function startLocalServer(repoRoot: string): Promise<LocalServer> {
  const hasNodeModules = await pathExists(path.join(repoRoot, "node_modules"));
  if (!hasNodeModules) {
    throw new Error(`${repoRoot} has no node_modules — install dependencies before running --agent-test.`);
  }

  const port = await findFreePort();
  const hasStartScript = await hasNpmScript(repoRoot, "start");

  let startScript = "dev";
  if (hasStartScript) {
    const buildOk = await runNpmScriptToCompletion(repoRoot, "build");
    if (!buildOk) {
      throw new Error(`"npm run build" failed in ${repoRoot} — fix the build before running --agent-test.`);
    }
    startScript = "start";
  }

  const child = spawn("npm", ["run", startScript], {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitForHealthy(baseUrl, () => exited);
  } catch (err) {
    child.kill();
    throw err;
  }

  return {
    baseUrl,
    async stop() {
      if (exited) return;
      child.kill();
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(resolve, 5_000);
      });
    },
  };
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function hasNpmScript(repoRoot: string, script: string): Promise<boolean> {
  try {
    const raw = await fs.readFile(path.join(repoRoot, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
    return Boolean(pkg.scripts?.[script]);
  } catch {
    return false;
  }
}

function runNpmScriptToCompletion(repoRoot: string, script: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("npm", ["run", script], {
      cwd: repoRoot,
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
