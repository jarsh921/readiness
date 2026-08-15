import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { RepoHandle } from "@readiness/core";
import { deriveNextApiRoutePaths } from "./corsMisconfig.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter((f) => isMatch(f, patterns));
    },
    packageJson: {},
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates: new Set(),
  };
}

describe("deriveNextApiRoutePaths", () => {
  it("derives the URL path for a root-level route file", async () => {
    const repo = fakeRepo({ "app/api/foo/route.ts": "..." });
    expect(await deriveNextApiRoutePaths(repo)).toEqual(["/api/foo"]);
  });

  it("derives the real URL path (not a path including apps/web/app) for a monorepo-nested route file", async () => {
    const repo = fakeRepo({ "apps/web/app/api/foo/route.ts": "..." });
    expect(await deriveNextApiRoutePaths(repo)).toEqual(["/api/foo"]);
  });

  it("handles multiple nested route files and extensions", async () => {
    const repo = fakeRepo({
      "apps/web/app/api/foo/route.ts": "...",
      "apps/web/app/api/bar/route.js": "...",
      "packages/shared/index.ts": "...",
    });
    expect(await deriveNextApiRoutePaths(repo)).toEqual(expect.arrayContaining(["/api/foo", "/api/bar"]));
  });
});
