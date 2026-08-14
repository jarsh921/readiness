import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";

const execFileMock = vi.fn();
vi.mock("node:child_process", () => ({ execFile: execFileMock }));

const { regenerateLockfile } = await import("./regenerateLockfile.js");

describe("regenerateLockfile", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    process.env.SUPER_SECRET_API_KEY = "sk-should-never-leak";
  });

  it("writes package.json + the old lockfile to a temp dir, runs npm install --package-lock-only there, and returns the regenerated content", async () => {
    let capturedCwd: string | undefined;
    execFileMock.mockImplementation((_cmd: string, args: string[], options: { cwd: string }, callback: (err: unknown, result?: unknown) => void) => {
      capturedCwd = options.cwd;
      expect(args).toEqual(["install", "--package-lock-only", "--no-audit", "--no-fund", "--ignore-scripts"]);
      // Simulate npm having rewritten the lockfile in place, same as the real command would.
      void writeFile(join(options.cwd, "package-lock.json"), '{"regenerated": true}', "utf-8").then(() => callback(null, { stdout: "", stderr: "" }));
    });

    const result = await regenerateLockfile('{"name":"acme","overrides":{"sharp":"^0.35.3"}}', '{"name":"acme"}');

    expect(result.packageLockContent).toBe('{"regenerated": true}');
    expect(result.error).toBeUndefined();
    expect(capturedCwd).toBeDefined();

    // Temp dir should be cleaned up afterward.
    await expect(access(capturedCwd!)).rejects.toThrow();
  });

  it("points npm's HOME and cache at the writable temp dir, not the ambient environment's", async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    let capturedCwd: string | undefined;
    execFileMock.mockImplementation((_cmd: string, _args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, callback: (err: unknown, result?: unknown) => void) => {
      capturedEnv = options.env;
      capturedCwd = options.cwd;
      void writeFile(join(options.cwd, "package-lock.json"), "{}", "utf-8").then(() => callback(null, { stdout: "", stderr: "" }));
    });

    await regenerateLockfile('{"name":"acme"}', "{}");

    expect(capturedEnv?.HOME).toBe(capturedCwd);
    expect(capturedEnv?.npm_config_cache).toBe(join(capturedCwd!, ".npm-cache"));
  });

  it("never passes the parent's full environment to the child process — only an explicit allowlist", async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    execFileMock.mockImplementation((_cmd: string, _args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, callback: (err: unknown, result?: unknown) => void) => {
      capturedEnv = options.env;
      void writeFile(join(options.cwd, "package-lock.json"), "{}", "utf-8").then(() => callback(null, { stdout: "", stderr: "" }));
    });

    await regenerateLockfile('{"name":"acme"}', "{}");

    expect(capturedEnv).toBeDefined();
    expect(capturedEnv!.SUPER_SECRET_API_KEY).toBeUndefined();
    expect(Object.keys(capturedEnv!).every((k) => ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "npm_config_cache"].includes(k))).toBe(true);
  });

  it("writes the exact package.json content it was given into the temp dir before running npm", async () => {
    let written: string | undefined;
    execFileMock.mockImplementation((_cmd: string, _args: string[], options: { cwd: string }, callback: (err: unknown, result?: unknown) => void) => {
      void (async () => {
        written = await readFile(join(options.cwd, "package.json"), "utf-8");
        await writeFile(join(options.cwd, "package-lock.json"), "{}", "utf-8");
        callback(null, { stdout: "", stderr: "" });
      })();
    });

    await regenerateLockfile('{"name":"acme","version":"1.2.3"}', "{}");

    expect(written).toBe('{"name":"acme","version":"1.2.3"}');
  });

  it("returns an error instead of throwing when npm fails", async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _options: unknown, callback: (err: unknown) => void) => {
      callback(new Error("npm error: ERESOLVE unable to resolve dependency tree"));
    });

    const result = await regenerateLockfile('{"name":"acme"}', "{}");

    expect(result.error).toContain("ERESOLVE");
    expect(result.packageLockContent).toBeUndefined();
  });

  it("returns an error instead of throwing when npm isn't available at all", async () => {
    execFileMock.mockImplementation((_cmd: string, _args: string[], _options: unknown, callback: (err: unknown) => void) => {
      const err = new Error("spawn npm ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      callback(err);
    });

    const result = await regenerateLockfile('{"name":"acme"}', "{}");

    expect(result.error).toContain("ENOENT");
  });
});
