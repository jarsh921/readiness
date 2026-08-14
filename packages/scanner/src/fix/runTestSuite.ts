import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Ecosystem } from "@readiness/core";

const execFileAsync = promisify(execFile);

// Generous but bounded — a real dependency install/test run can genuinely
// take a while, but this whole feature already competes for time against
// the LLM calls within one create-fix-pr request (maxDuration=300), so
// neither step gets to run unbounded.
const INSTALL_TIMEOUT_MS = 90_000;
const TEST_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

/**
 * Explicit allowlist, NOT process.env passthrough. This subprocess runs
 * arbitrary code from a user's own repo (their install scripts if not
 * blocked, their test files always) on the same infrastructure that holds
 * ANTHROPIC_API_KEY, GITHUB_APP_PRIVATE_KEY, POSTGRES_URL, Stripe keys,
 * etc. — those must simply not exist in this child process's environment,
 * regardless of what the repo's code tries to read. Only PATH passes
 * through from the ambient environment; HOME/TMPDIR/TEMP/TMP are pointed
 * at `homeDir` (the same writable tmpdir already used as `cwd`) rather
 * than the ambient values — found live: this sandbox's ambient $HOME isn't
 * writable, so npm/pip/mvn's own cache-dir creation fails with a
 * confusing, registry-looking error that's actually a permission problem
 * (see regenerateLockfile.ts, which found and fixed the same failure in a
 * sibling code path).
 */
function sandboxedEnv(homeDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const path = process.env.PATH;
  if (path !== undefined) env.PATH = path;
  env.HOME = homeDir;
  env.TMPDIR = homeDir;
  env.TEMP = homeDir;
  env.TMP = homeDir;
  env.npm_config_cache = join(homeDir, ".npm-cache");
  return env;
}

export interface RunCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** Set on a non-zero exit, a timeout, or the command not being found — always human-readable. */
  error?: string;
}

/**
 * Installs dependencies for real (not --package-lock-only — a test run
 * needs an actual, working node_modules/venv/.m2, not just a resolved
 * lockfile). --ignore-scripts blocks npm lifecycle scripts (a known
 * real-world supply-chain attack vector) even at the cost of some repos
 * with native/build-step dependencies failing to install cleanly — that's
 * an accepted tradeoff: the caller treats a failed install as "skip this
 * fix, don't force it," never as a reason to loosen this. --omit=optional
 * skips optionalDependencies (native-binary fallbacks, platform variants,
 * etc.) — found live: Vercel's sandbox only has 500MB of /tmp scratch
 * space total (npm's own download cache and the extracted node_modules
 * both have to fit in it simultaneously), and optional deps that do
 * happen to match the sandbox's linux/x64 platform were real, avoidable
 * weight toward that ceiling for dependencies nothing here actually needs.
 */
export async function installDependencies(cwd: string, ecosystem: Ecosystem): Promise<RunCommandResult> {
  if (ecosystem === "npm") return runCommand("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--omit=optional"], cwd, INSTALL_TIMEOUT_MS);
  if (ecosystem === "pip") return runCommand("pip", ["install", "-r", "requirements.txt"], cwd, INSTALL_TIMEOUT_MS);
  return runCommand("mvn", ["-B", "install", "-DskipTests", "-Dmaven.test.skip=true"], cwd, INSTALL_TIMEOUT_MS);
}

/** Runs the repo's own test command for real — this is what actually verifies a generated test isn't vacuous, instead of trusting the model's output blindly. */
export async function runTests(cwd: string, ecosystem: Ecosystem): Promise<RunCommandResult> {
  if (ecosystem === "npm") return runCommand("npm", ["test"], cwd, TEST_TIMEOUT_MS);
  if (ecosystem === "pip") return runCommand("pytest", [], cwd, TEST_TIMEOUT_MS);
  return runCommand("mvn", ["-B", "test"], cwd, TEST_TIMEOUT_MS);
}

async function runCommand(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<RunCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      env: sandboxedEnv(cwd),
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean; signal?: string };
    const timedOut = e.killed && e.signal === "SIGTERM";
    // Found live: a real npm install ran the sandbox's 500MB /tmp scratch
    // space out of room mid-extract, and the raw error was a multi-hundred-
    // character wall of npm notices with pacote's own "ENOSPC" buried deep
    // inside — surfaced here as its own clear, specific reason instead,
    // same as the timeout special-case above. This is a real ceiling for
    // any repo whose full dependency tree doesn't fit in 500MB, not
    // something a bigger budget or timeout can work around.
    const outOfDisk = /ENOSPC/.test(e.stderr ?? "") || /ENOSPC/.test(e.message ?? "");
    return {
      ok: false,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
      error: timedOut
        ? `${cmd} timed out after ${timeoutMs / 1000}s`
        : outOfDisk
          ? `${cmd} ran out of disk space in the sandbox (this repo's dependencies don't fit in the environment's 500MB scratch space)`
          : (e.message ?? `${cmd} failed`),
    };
  }
}
