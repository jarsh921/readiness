import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySecurityHeadersFix } from "./addSecurityHeaders.js";

describe("applySecurityHeadersFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("adds a headers() block to a CJS next.config.js", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-headers-"));
    await writeFile(join(dir, "next.config.js"), "module.exports = {};\n", "utf-8");

    const result = await applySecurityHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ checkId: "security.missing-headers", files: ["next.config.js"], applied: true, skipped: false });
    expect(result.diffs).toHaveLength(1);
    const written = await readFile(join(dir, "next.config.js"), "utf-8");
    expect(written).toContain("async headers()");
    expect(written).toContain("Content-Security-Policy");
    expect(written).toContain("Permissions-Policy");
  });

  it("adds a headers() block to an ESM next.config.mjs (export default)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-headers-"));
    await writeFile(join(dir, "next.config.mjs"), "export default {};\n", "utf-8");

    const result = await applySecurityHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result.applied).toBe(true);
    expect(result.files).toEqual(["next.config.mjs"]);
    const written = await readFile(join(dir, "next.config.mjs"), "utf-8");
    expect(written).toContain("async headers()");
  });

  it("prefers next.config.js over .mjs/.ts when more than one candidate exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-headers-"));
    await writeFile(join(dir, "next.config.js"), "module.exports = {};\n", "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "export default {};\n", "utf-8");

    const result = await applySecurityHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["next.config.js"]);
    const mjsContent = await readFile(join(dir, "next.config.mjs"), "utf-8");
    expect(mjsContent).toBe("export default {};\n");
  });

  it("skips with a reason when no next.config, netlify.toml, or vercel.json exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-headers-"));

    const result = await applySecurityHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({
      applied: false,
      skipped: true,
      reason: "no next.config.js/.mjs, netlify.toml, or vercel.json found — set these headers manually at wherever this app is served from",
    });
  });

  it("skips with a reason when a headers key already exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-headers-"));
    const existing = "module.exports = { async headers() { return []; } };\n";
    await writeFile(join(dir, "next.config.js"), existing, "utf-8");

    const result = await applySecurityHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(true);
    const unchanged = await readFile(join(dir, "next.config.js"), "utf-8");
    expect(unchanged).toBe(existing);
  });

  it("does not write to disk in dry-run mode, but still reports the diff", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-headers-"));
    const original = "module.exports = {};\n";
    await writeFile(join(dir, "next.config.js"), original, "utf-8");

    const result = await applySecurityHeadersFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.diffs?.[0].diff).toContain("headers()");
    const unchanged = await readFile(join(dir, "next.config.js"), "utf-8");
    expect(unchanged).toBe(original);
  });
});
