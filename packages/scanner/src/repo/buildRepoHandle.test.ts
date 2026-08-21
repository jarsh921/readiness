import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalRepoReader } from "./localRepoReader.js";
import { buildRepoHandleFromReader } from "./buildRepoHandle.js";

describe("buildRepoHandleFromReader — workspace-root lockfile fallback", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("resolves versions from a workspace-root lockfile when the scanned member has none of its own — regression: found live dogfooding this scanner against its own monorepo, where scanning apps/hosted alone silently fell back to package.json's range floor instead of the lockfile-pinned, already-patched version", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-wsroot-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(memberDir + "/package.json", JSON.stringify({ name: "hosted", dependencies: { next: "^15.0.3" } }), "utf-8");

    const lockfile = {
      packages: {
        "": { name: "root" },
        "apps/hosted/node_modules/next": { version: "15.5.22" },
      },
    };
    await writeFile(join(dir, "package-lock.json"), JSON.stringify(lockfile), "utf-8");

    const reader = createLocalRepoReader(memberDir);
    const handle = await buildRepoHandleFromReader(reader, memberDir);

    expect(handle.resolvedDependencyVersions.get("next")).toEqual([{ version: "15.5.22", path: "apps/hosted/node_modules/next" }]);
  });

  it("filters out an unrelated sibling workspace member's own dependency versions", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-wsroot-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(memberDir + "/package.json", JSON.stringify({ name: "hosted" }), "utf-8");

    const lockfile = {
      packages: {
        "": { name: "root" },
        "apps/hosted/node_modules/left-pad": { version: "1.3.0" },
        "apps/web/node_modules/left-pad": { version: "0.0.1" }, // a sibling package's own copy — should not leak into apps/hosted's results
      },
    };
    await writeFile(join(dir, "package-lock.json"), JSON.stringify(lockfile), "utf-8");

    const reader = createLocalRepoReader(memberDir);
    const handle = await buildRepoHandleFromReader(reader, memberDir);

    expect(handle.resolvedDependencyVersions.get("left-pad")).toEqual([{ version: "1.3.0", path: "apps/hosted/node_modules/left-pad" }]);
  });

  it("keeps a hoisted (root-level) entry with no workspace-member prefix — reachable from any member via Node's normal node_modules walk-up", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-wsroot-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(memberDir + "/package.json", JSON.stringify({ name: "hosted" }), "utf-8");

    const lockfile = {
      packages: {
        "": { name: "root" },
        "node_modules/lodash": { version: "4.17.21" },
      },
    };
    await writeFile(join(dir, "package-lock.json"), JSON.stringify(lockfile), "utf-8");

    const reader = createLocalRepoReader(memberDir);
    const handle = await buildRepoHandleFromReader(reader, memberDir);

    expect(handle.resolvedDependencyVersions.get("lodash")).toEqual([{ version: "4.17.21", path: "node_modules/lodash" }]);
  });

  it("a member's own nested override shadows an unrelated hoisted root copy of the same package — regression: an earlier version of this filter reported BOTH, resurrecting a vulnerability in a sibling package's pinned version that this member's own imports never actually reach", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-wsroot-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(memberDir + "/package.json", JSON.stringify({ name: "hosted", dependencies: { next: "^15.0.3" } }), "utf-8");

    const lockfile = {
      packages: {
        "": { name: "root" },
        "node_modules/next": { version: "14.2.35" }, // belongs to some other sibling package
        "apps/hosted/node_modules/next": { version: "15.5.22" }, // apps/hosted's own real, resolved version
      },
    };
    await writeFile(join(dir, "package-lock.json"), JSON.stringify(lockfile), "utf-8");

    const reader = createLocalRepoReader(memberDir);
    const handle = await buildRepoHandleFromReader(reader, memberDir);

    expect(handle.resolvedDependencyVersions.get("next")).toEqual([{ version: "15.5.22", path: "apps/hosted/node_modules/next" }]);
  });

  it("does not search past a .git boundary with no lockfile — falls back to package.json ranges instead of risking an unrelated ancestor lockfile", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-wsroot-"));
    // A lockfile OUTSIDE the git repo entirely — must never be picked up.
    await writeFile(join(dir, "package-lock.json"), JSON.stringify({ packages: { "node_modules/next": { version: "99.0.0" } } }), "utf-8");
    const repoDir = join(dir, "repo");
    await mkdir(join(repoDir, ".git"), { recursive: true });
    const memberDir = join(repoDir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(memberDir + "/package.json", JSON.stringify({ name: "hosted", dependencies: { next: "^15.0.3" } }), "utf-8");

    const reader = createLocalRepoReader(memberDir);
    const handle = await buildRepoHandleFromReader(reader, memberDir);

    expect(handle.resolvedDependencyVersions.get("next")).toEqual([{ version: "15.0.3" }]);
  });

  it("uses the member's own lockfile directly when it has one, without walking up at all", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-wsroot-"));
    await writeFile(dir + "/package.json", JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(dir + "/package-lock.json", JSON.stringify({ packages: { "node_modules/next": { version: "15.5.22" } } }), "utf-8");

    const reader = createLocalRepoReader(dir);
    const handle = await buildRepoHandleFromReader(reader, dir);

    expect(handle.resolvedDependencyVersions.get("next")).toEqual([{ version: "15.5.22", path: "node_modules/next" }]);
  });

  it("falls back to package.json ranges when no lockfile exists anywhere up to the git root", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-wsroot-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(memberDir + "/package.json", JSON.stringify({ name: "hosted", dependencies: { next: "^15.0.3" } }), "utf-8");

    const reader = createLocalRepoReader(memberDir);
    const handle = await buildRepoHandleFromReader(reader, memberDir);

    expect(handle.resolvedDependencyVersions.get("next")).toEqual([{ version: "15.0.3" }]);
  });
});
