import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findGitRoot } from "./findGitRoot.js";

describe("findGitRoot", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("returns the start directory itself when it has its own .git", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-gitroot-"));
    await mkdir(join(dir, ".git"), { recursive: true });

    expect(await findGitRoot(dir)).toBe(dir);
  });

  it("walks up to find an ancestor's .git", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-gitroot-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    const nested = join(dir, "apps", "hosted");
    await mkdir(nested, { recursive: true });

    expect(await findGitRoot(nested)).toBe(dir);
  });

  it("returns undefined when no .git exists anywhere up to the filesystem root", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-gitroot-"));
    const nested = join(dir, "a", "b", "c");
    await mkdir(nested, { recursive: true });

    expect(await findGitRoot(nested)).toBeUndefined();
  });
});
