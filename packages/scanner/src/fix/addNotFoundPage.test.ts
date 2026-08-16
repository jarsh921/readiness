import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyNotFoundPageFix, NOT_FOUND_PAGE_TEMPLATE } from "./addNotFoundPage.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("applyNotFoundPageFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("targets src/app/not-found.tsx when a src/app dir exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-notfound-"));
    await mkdir(join(dir, "src", "app"), { recursive: true });
    await writeFile(join(dir, "src", "app", "page.tsx"), "export default function Page() { return null; }", "utf-8");

    const result = await applyNotFoundPageFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ checkId: "functional.generic-error-page", files: ["src/app/not-found.tsx"], applied: true, skipped: false });
    const written = await readFile(join(dir, "src", "app", "not-found.tsx"), "utf-8");
    expect(written).toBe(NOT_FOUND_PAGE_TEMPLATE);
  });

  it("falls back to app/not-found.tsx when there's no src/app dir", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-notfound-"));
    await mkdir(join(dir, "app"), { recursive: true });

    const result = await applyNotFoundPageFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["app/not-found.tsx"]);
    const written = await readFile(join(dir, "app", "not-found.tsx"), "utf-8");
    expect(written).toBe(NOT_FOUND_PAGE_TEMPLATE);
  });

  it("skips with a reason when not-found.tsx already exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-notfound-"));
    await mkdir(join(dir, "app"), { recursive: true });
    await writeFile(join(dir, "app", "not-found.tsx"), "already here", "utf-8");

    const result = await applyNotFoundPageFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, reason: "app/not-found.tsx already exists" });
    const unchanged = await readFile(join(dir, "app", "not-found.tsx"), "utf-8");
    expect(unchanged).toBe("already here");
  });

  it("does not write to disk in dry-run mode, but still reports a diff", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-notfound-"));
    await mkdir(join(dir, "app"), { recursive: true });

    const result = await applyNotFoundPageFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.diffs?.[0].diff).toContain(NOT_FOUND_PAGE_TEMPLATE);
    expect(await exists(join(dir, "app", "not-found.tsx"))).toBe(false);
  });
});
