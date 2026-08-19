import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyVercelHeadersFix, computeVercelHeadersInsertion } from "./addVercelHeaders.js";

describe("computeVercelHeadersInsertion", () => {
  it("adds a headers array when none exists, preserving other top-level keys", () => {
    const existing = JSON.stringify({ buildCommand: "npm run build" });
    const result = computeVercelHeadersInsertion(existing);
    expect(result.applicable).toBe(true);
    const parsed = JSON.parse(result.newContent);
    expect(parsed.buildCommand).toBe("npm run build");
    expect(parsed.headers).toHaveLength(1);
    expect(parsed.headers[0].source).toBe("/(.*)");
    expect(parsed.headers[0].headers).toContainEqual({ key: "Content-Security-Policy", value: expect.any(String) });
  });

  it("appends to an existing headers array without disturbing other rules", () => {
    const existing = JSON.stringify({
      headers: [{ source: "/api/(.*)", headers: [{ key: "Cache-Control", value: "no-store" }] }],
    });
    const result = computeVercelHeadersInsertion(existing);
    expect(result.applicable).toBe(true);
    const parsed = JSON.parse(result.newContent);
    expect(parsed.headers).toHaveLength(2);
    expect(parsed.headers[0].source).toBe("/api/(.*)");
    expect(parsed.headers[1].source).toBe("/(.*)");
  });

  it("declines when a catch-all headers rule already exists", () => {
    const existing = JSON.stringify({ headers: [{ source: "/(.*)", headers: [{ key: "X-Foo", value: "bar" }] }] });
    const result = computeVercelHeadersInsertion(existing);
    expect(result.applicable).toBe(false);
    expect(result.newContent).toBe(existing);
  });

  it("declines when vercel.json isn't valid JSON", () => {
    const result = computeVercelHeadersInsertion("{ not valid json");
    expect(result.applicable).toBe(false);
    expect(result.reason).toContain("valid JSON");
  });
});

describe("applyVercelHeadersFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("skips with a reason when there's no vercel.json — never guesses this is a Vercel project", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-vercel-"));
    await writeFile(join(dir, "vite.config.ts"), "export default {};\n", "utf-8");

    const result = await applyVercelHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, reason: "no vercel.json found", files: [] });
  });

  it("merges a headers rule into an existing vercel.json", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-vercel-"));
    await writeFile(join(dir, "vercel.json"), JSON.stringify({ buildCommand: "npm run build" }), "utf-8");

    const result = await applyVercelHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: ["vercel.json"] });
    const written = JSON.parse(await readFile(join(dir, "vercel.json"), "utf-8"));
    expect(written.buildCommand).toBe("npm run build");
    expect(written.headers[0].source).toBe("/(.*)");
  });

  it("declines when vercel.json already has a catch-all headers rule", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-vercel-"));
    const original = JSON.stringify({ headers: [{ source: "/(.*)", headers: [{ key: "X-Foo", value: "bar" }] }] });
    await writeFile(join(dir, "vercel.json"), original, "utf-8");

    const result = await applyVercelHeadersFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true });
    const unchanged = await readFile(join(dir, "vercel.json"), "utf-8");
    expect(unchanged).toBe(original);
  });

  it("does not write to disk in dry-run mode, but still reports a diff", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-vercel-"));
    const original = JSON.stringify({ buildCommand: "npm run build" });
    await writeFile(join(dir, "vercel.json"), original, "utf-8");

    const result = await applyVercelHeadersFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.diffs?.[0].diff).toContain("Content-Security-Policy");
    const unchanged = await readFile(join(dir, "vercel.json"), "utf-8");
    expect(unchanged).toBe(original);
  });
});
