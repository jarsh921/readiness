import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyNetlifyHeadersFix, computeNetlifyHeadersInsertion, NETLIFY_HEADERS_BLOCK } from "./addNetlifyHeaders.js";

describe("computeNetlifyHeadersInsertion", () => {
  it("writes the headers block when no _headers file exists yet", () => {
    const result = computeNetlifyHeadersInsertion(undefined);
    expect(result.applicable).toBe(true);
    expect(result.newContent).toBe(NETLIFY_HEADERS_BLOCK);
  });

  it("writes the headers block when _headers exists but is empty", () => {
    const result = computeNetlifyHeadersInsertion("   \n  ");
    expect(result.applicable).toBe(true);
  });

  it("declines when _headers already has real content", () => {
    const existing = "/api/*\n  Cache-Control: no-store\n";
    const result = computeNetlifyHeadersInsertion(existing);
    expect(result.applicable).toBe(false);
    expect(result.newContent).toBe(existing);
  });
});

describe("applyNetlifyHeadersFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("skips with a reason when there's no netlify.toml — never guesses this is a Netlify project", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-netlify-"));
    await writeFile(join(dir, "vite.config.ts"), "export default {};\n", "utf-8");

    const result = await applyNetlifyHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, reason: "no netlify.toml found", files: [] });
  });

  it("writes public/_headers when a public/ dir exists (Vite/CRA's copy-verbatim convention)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-netlify-"));
    await writeFile(join(dir, "netlify.toml"), "[build]\n  command = \"npm run build\"\n", "utf-8");
    await mkdir(join(dir, "public"), { recursive: true });
    await writeFile(join(dir, "public", "favicon.ico"), "", "utf-8");

    const result = await applyNetlifyHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: ["public/_headers"] });
    const written = await readFile(join(dir, "public", "_headers"), "utf-8");
    expect(written).toContain("Content-Security-Policy");
    expect(written).toContain("Permissions-Policy");
  });

  it("falls back to a root _headers file when there's no public/ dir", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-netlify-"));
    await writeFile(join(dir, "netlify.toml"), "[build]\n  command = \"npm run build\"\n", "utf-8");

    const result = await applyNetlifyHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["_headers"]);
    const written = await readFile(join(dir, "_headers"), "utf-8");
    expect(written).toContain("X-Frame-Options");
  });

  it("declines when a _headers file already has content", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-netlify-"));
    await writeFile(join(dir, "netlify.toml"), "[build]\n", "utf-8");
    await writeFile(join(dir, "_headers"), "/api/*\n  Cache-Control: no-store\n", "utf-8");

    const result = await applyNetlifyHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true });
    const unchanged = await readFile(join(dir, "_headers"), "utf-8");
    expect(unchanged).toBe("/api/*\n  Cache-Control: no-store\n");
  });

  it("does not write to disk in dry-run mode, but still reports a diff", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-netlify-"));
    await writeFile(join(dir, "netlify.toml"), "[build]\n", "utf-8");

    const result = await applyNetlifyHeadersFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.diffs?.[0].diff).toContain("Content-Security-Policy");
    await expect(readFile(join(dir, "_headers"), "utf-8")).rejects.toThrow();
  });
});
