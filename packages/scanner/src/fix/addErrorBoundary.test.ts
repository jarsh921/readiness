import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyErrorBoundaryFix, ERROR_BOUNDARY_TEMPLATE } from "./addErrorBoundary.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("applyErrorBoundaryFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("targets src/app/error.tsx when a src/app dir exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-errbound-"));
    await mkdir(join(dir, "src", "app"), { recursive: true });
    await writeFile(join(dir, "src", "app", "page.tsx"), "export default function Page() { return null; }", "utf-8");

    const result = await applyErrorBoundaryFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ checkId: "reliability.missing-error-boundary", files: ["src/app/error.tsx"], applied: true, skipped: false });
    const written = await readFile(join(dir, "src", "app", "error.tsx"), "utf-8");
    expect(written).toBe(ERROR_BOUNDARY_TEMPLATE);
  });

  it("falls back to app/error.tsx when there's no src/app dir", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-errbound-"));
    await mkdir(join(dir, "app"), { recursive: true });
    await writeFile(join(dir, "app", "page.tsx"), "export default function Page() { return null; }", "utf-8");

    const result = await applyErrorBoundaryFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["app/error.tsx"]);
    const written = await readFile(join(dir, "app", "error.tsx"), "utf-8");
    expect(written).toBe(ERROR_BOUNDARY_TEMPLATE);
  });

  it("skips with a reason when error.tsx already exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-errbound-"));
    await mkdir(join(dir, "app"), { recursive: true });
    await writeFile(join(dir, "app", "error.tsx"), "already here", "utf-8");

    const result = await applyErrorBoundaryFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, reason: "app/error.tsx already exists" });
    const unchanged = await readFile(join(dir, "app", "error.tsx"), "utf-8");
    expect(unchanged).toBe("already here");
  });

  it("does not write to disk in dry-run mode, but still reports a diff", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-errbound-"));
    await mkdir(join(dir, "app"), { recursive: true });

    const result = await applyErrorBoundaryFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.diffs?.[0].diff).toContain(ERROR_BOUNDARY_TEMPLATE);
    expect(await exists(join(dir, "app", "error.tsx"))).toBe(false);
  });
});
