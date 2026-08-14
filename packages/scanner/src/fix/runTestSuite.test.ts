import { describe, it, expect, vi, beforeEach } from "vitest";
import { join } from "node:path";

const execFileMock = vi.fn();
vi.mock("node:child_process", () => ({ execFile: execFileMock }));

const { installDependencies, runTests } = await import("./runTestSuite.js");

function succeed(stdout = "ok", stderr = "") {
  execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, callback: (err: unknown, result?: unknown) => void) => {
    callback(null, { stdout, stderr });
  });
}

describe("runTestSuite", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    process.env.SUPER_SECRET_API_KEY = "sk-should-never-leak";
  });

  it("never passes the parent's full environment to the child process — only an explicit allowlist", async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    execFileMock.mockImplementation((_cmd: string, _args: string[], opts: { env: NodeJS.ProcessEnv }, callback: (err: unknown, result?: unknown) => void) => {
      capturedEnv = opts.env;
      callback(null, { stdout: "", stderr: "" });
    });

    await installDependencies("/tmp/repo", "npm");

    expect(capturedEnv).toBeDefined();
    expect(capturedEnv!.SUPER_SECRET_API_KEY).toBeUndefined();
    expect(Object.keys(capturedEnv!).every((k) => ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "npm_config_cache"].includes(k))).toBe(true);
  });

  it("points HOME/TMPDIR/TEMP/TMP and npm's own cache dir at the writable cwd, not the ambient (possibly unwritable) environment", async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    execFileMock.mockImplementation((_cmd: string, _args: string[], opts: { env: NodeJS.ProcessEnv }, callback: (err: unknown, result?: unknown) => void) => {
      capturedEnv = opts.env;
      callback(null, { stdout: "", stderr: "" });
    });

    await installDependencies("/tmp/some-repo-dir", "npm");

    expect(capturedEnv!.HOME).toBe("/tmp/some-repo-dir");
    expect(capturedEnv!.TMPDIR).toBe("/tmp/some-repo-dir");
    expect(capturedEnv!.TEMP).toBe("/tmp/some-repo-dir");
    expect(capturedEnv!.TMP).toBe("/tmp/some-repo-dir");
    expect(capturedEnv!.npm_config_cache).toBe(join("/tmp/some-repo-dir", ".npm-cache"));
  });

  it("runs npm install with --ignore-scripts to block lifecycle scripts", async () => {
    let capturedArgs: string[] | undefined;
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, callback: (err: unknown, result?: unknown) => void) => {
      capturedArgs = args;
      callback(null, { stdout: "", stderr: "" });
    });

    await installDependencies("/tmp/repo", "npm");

    expect(capturedArgs).toContain("--ignore-scripts");
  });

  it("runs npm install with --omit=optional to reduce peak disk usage in the sandbox's limited /tmp", async () => {
    let capturedArgs: string[] | undefined;
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, callback: (err: unknown, result?: unknown) => void) => {
      capturedArgs = args;
      callback(null, { stdout: "", stderr: "" });
    });

    await installDependencies("/tmp/repo", "npm");

    expect(capturedArgs).toContain("--omit=optional");
  });

  it("reports a clear, specific reason when the sandbox runs out of disk space (ENOSPC), instead of the raw npm/tar error wall", async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, callback: (err: unknown) => void) => {
      const err = new Error(
        "Command failed: npm install --no-audit --no-fund --ignore-scripts --omit=optional\nnpm warn tar TAR_ENTRY_ERROR ENOSPC: no space left on device, write",
      ) as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
      err.stdout = "";
      err.stderr = "npm warn tar TAR_ENTRY_ERROR ENOSPC: no space left on device, write";
      callback(err);
    });

    const result = await installDependencies("/tmp/repo", "npm");

    expect(result.ok).toBe(false);
    expect(result.error).toContain("ran out of disk space in the sandbox");
    expect(result.error).not.toContain("TAR_ENTRY_ERROR");
  });

  it("runs the right install command per ecosystem", async () => {
    const calls: Array<[string, string[]]> = [];
    execFileMock.mockImplementation((cmd: string, args: string[], _opts: unknown, callback: (err: unknown, result?: unknown) => void) => {
      calls.push([cmd, args]);
      callback(null, { stdout: "", stderr: "" });
    });

    await installDependencies("/tmp/repo", "npm");
    await installDependencies("/tmp/repo", "pip");
    await installDependencies("/tmp/repo", "maven");

    expect(calls[0][0]).toBe("npm");
    expect(calls[1]).toEqual(["pip", ["install", "-r", "requirements.txt"]]);
    expect(calls[2][0]).toBe("mvn");
    expect(calls[2][1]).toContain("install");
  });

  it("runs the right test command per ecosystem", async () => {
    const calls: Array<[string, string[]]> = [];
    execFileMock.mockImplementation((cmd: string, args: string[], _opts: unknown, callback: (err: unknown, result?: unknown) => void) => {
      calls.push([cmd, args]);
      callback(null, { stdout: "", stderr: "" });
    });

    await runTests("/tmp/repo", "npm");
    await runTests("/tmp/repo", "pip");
    await runTests("/tmp/repo", "maven");

    expect(calls[0]).toEqual(["npm", ["test"]]);
    expect(calls[1]).toEqual(["pytest", []]);
    expect(calls[2]).toEqual(["mvn", ["-B", "test"]]);
  });

  it("returns ok:true with stdout/stderr on success", async () => {
    succeed("3 passing", "");
    const result = await runTests("/tmp/repo", "npm");
    expect(result).toEqual({ ok: true, stdout: "3 passing", stderr: "" });
  });

  it("returns ok:false with a readable error on a non-zero exit, without throwing", async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, callback: (err: unknown) => void) => {
      const err = new Error("Command failed") as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
      err.stdout = "1 failing";
      err.stderr = "AssertionError: expected 1 to be 2";
      callback(err);
    });

    const result = await runTests("/tmp/repo", "npm");

    expect(result.ok).toBe(false);
    expect(result.stdout).toBe("1 failing");
    expect(result.stderr).toContain("AssertionError");
  });

  it("reports a timeout specifically when the process was killed by the timeout", async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, callback: (err: unknown) => void) => {
      const err = new Error("Command timed out") as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
      err.killed = true;
      err.signal = "SIGTERM";
      callback(err);
    });

    const result = await runTests("/tmp/repo", "npm");

    expect(result.ok).toBe(false);
    expect(result.error).toContain("timed out");
  });
});
