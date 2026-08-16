import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyProcessCrashHandlerFix, computeCrashHandlerInsertion, CRASH_HANDLER_TEMPLATE } from "./addProcessCrashHandler.js";

describe("computeCrashHandlerInsertion", () => {
  it("appends the handler block after the existing content", () => {
    const { newContent } = computeCrashHandlerInsertion("const app = require('express')();\napp.listen(3000);");
    expect(newContent).toBe(`const app = require('express')();\napp.listen(3000);\n${CRASH_HANDLER_TEMPLATE}`);
  });
});

describe("applyProcessCrashHandlerFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("uses package.json's main field as the entry file when it points at a real file", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-crashhandler-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ main: "src/entry.js" }), "utf-8");
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "entry.js"), "const app = require('express')();\napp.listen(3000);", "utf-8");

    const result = await applyProcessCrashHandlerFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ checkId: "reliability.missing-process-crash-handler", files: ["src/entry.js"], applied: true, skipped: false });
    const written = await readFile(join(dir, "src", "entry.js"), "utf-8");
    expect(written).toContain("uncaughtException");
    expect(written).toContain("unhandledRejection");
  });

  it("falls back to a common candidate filename when main is missing or points nowhere real", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-crashhandler-"));
    await writeFile(join(dir, "package.json"), "{}", "utf-8");
    await writeFile(join(dir, "server.js"), "const app = require('express')();\napp.listen(3000);", "utf-8");

    const result = await applyProcessCrashHandlerFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["server.js"]);
    const written = await readFile(join(dir, "server.js"), "utf-8");
    expect(written).toContain("uncaughtException");
  });

  it("skips with a clear reason when no entry file can be found", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-crashhandler-"));
    await writeFile(join(dir, "package.json"), "{}", "utf-8");

    const result = await applyProcessCrashHandlerFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true });
    expect(result.reason).toContain("couldn't determine the server's entry file");
  });

  it("does not write to disk in dry-run mode, but still reports a diff", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-crashhandler-"));
    await writeFile(join(dir, "package.json"), "{}", "utf-8");
    await writeFile(join(dir, "server.js"), "const app = require('express')();", "utf-8");

    const result = await applyProcessCrashHandlerFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.diffs?.[0].diff).toContain("uncaughtException");
    const unchanged = await readFile(join(dir, "server.js"), "utf-8");
    expect(unchanged).toBe("const app = require('express')();");
  });
});
