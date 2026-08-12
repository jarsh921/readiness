import { execFile } from "node:child_process";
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

// Explicit allowlist, NOT process.env passthrough. This subprocess runs
// arbitrary code from a user's own repo (their install scripts if not
// blocked, their test files always) on the same infrastructure that holds
// ANTHROPIC_API_KEY, GITHUB_APP_PRIVATE_KEY, POSTGRES_URL, Stripe keys,
// etc. — those must simply not exist in this child process's environment,
// regardless of what the repo's code tries to read. Only what npm/pip/mvn
// actually need to run at all: PATH to find their own binaries, HOME/TMP*
// for cache/config directories they expect to exist.
const ENV_ALLOWLIST = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP"] as const;

function sandboxedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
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
 * fix, don't force it," never as a reason to loosen this.
 */
export async function installDependencies(cwd: string, ecosystem: Ecosystem): Promise<RunCommandResult> {
  if (ecosystem === "npm") return runCommand("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], cwd, INSTALL_TIMEOUT_MS);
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
      env: sandboxedEnv(),
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean; signal?: string };
    const timedOut = e.killed && e.signal === "SIGTERM";
    return {
      ok: false,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
      error: timedOut ? `${cmd} timed out after ${timeoutMs / 1000}s` : (e.message ?? `${cmd} failed`),
    };
  }
}
