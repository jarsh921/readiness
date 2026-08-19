import { describe, it, expect } from "vitest";
import type { RepoHandle } from "@readiness/core";
import { withOverlayFiles } from "./overlayRepoHandle.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return Object.keys(files);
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
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
  };
}

describe("withOverlayFiles", () => {
  it("serves an overlay file that isn't in the underlying repo", async () => {
    const repo = fakeRepo({});
    const overlaid = withOverlayFiles(repo, { "coverage.json": '{"files":{}}' });
    expect(await overlaid.readFile("coverage.json")).toBe('{"files":{}}');
  });

  it("falls through to the underlying repo for non-overlaid paths", async () => {
    const repo = fakeRepo({ "src/foo.ts": "export const x = 1;" });
    const overlaid = withOverlayFiles(repo, { "coverage.json": "{}" });
    expect(await overlaid.readFile("src/foo.ts")).toBe("export const x = 1;");
  });

  it("prefers the overlay when the same path exists in both", async () => {
    const repo = fakeRepo({ "coverage.json": "underlying" });
    const overlaid = withOverlayFiles(repo, { "coverage.json": "overlaid" });
    expect(await overlaid.readFile("coverage.json")).toBe("overlaid");
  });

  it("leaves glob() untouched — overlay files stay invisible to it", async () => {
    const repo = fakeRepo({ "src/foo.ts": "x" });
    const overlaid = withOverlayFiles(repo, { "coverage.json": "{}" });
    expect(await overlaid.glob("**/*")).toEqual(["src/foo.ts"]);
  });
});
