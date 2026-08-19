import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { RepoReader } from "@readiness/core";
import { parseIosDependencies } from "./iosManifest.js";
import { createLocalRepoReader } from "./localRepoReader.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../fixtures/sample-ios");

describe("parseIosDependencies — real fixture (Podfile.lock + Package.resolved)", () => {
  it("resolves an SPM pin's git location into OSV's SwiftURL package-name format", async () => {
    const { dependencies } = await parseIosDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("github.com/apple/swift-nio")).toBe("2.41.0");
  });

  it("does not resolve a branch-pinned SPM dependency (no version, just a revision) but still counts it as seen", async () => {
    const { dependencies, allCoordinates } = await parseIosDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.has("github.com/example/branch-pinned-example")).toBe(false);
    expect(allCoordinates.has("github.com/example/branch-pinned-example")).toBe(true);
  });

  it("includes CocoaPods pod names in allCoordinates but never in dependencies — OSV has no CocoaPods ecosystem to check them against", async () => {
    const { dependencies, allCoordinates } = await parseIosDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(allCoordinates.has("Alamofire")).toBe(true);
    expect(allCoordinates.has("SDWebImage")).toBe(true);
    expect(allCoordinates.has("SDWebImage/Core")).toBe(true);
    expect(dependencies.has("Alamofire")).toBe(false);
    expect(dependencies.has("SDWebImage")).toBe(false);
  });

  it("reports hasLockfile: true", async () => {
    const { hasLockfile } = await parseIosDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(hasLockfile).toBe(true);
  });

  it("coverage reflects the 2 SPM pins seen, only 1 resolved to a real version", async () => {
    const { coverage } = await parseIosDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(coverage).toEqual({ resolved: 1, total: 2 });
  });

  it("DI refactor parity: a fake in-memory RepoReader over the same fixture content produces identical output to the real local-fs reader", async () => {
    const local = await parseIosDependencies(createLocalRepoReader(FIXTURE_ROOT));

    const files = ["Podfile.lock", "Package.resolved"];
    const map = new Map<string, string>();
    for (const relPath of files) map.set(relPath, await readFile(join(FIXTURE_ROOT, relPath), "utf-8"));
    const fakeReader: RepoReader = {
      async readFile(path: string) {
        return map.get(path);
      },
      async glob(patterns: string | string[]) {
        const list = Array.isArray(patterns) ? patterns : [patterns];
        if (list.some((p) => p.includes("Podfile.lock"))) return [...map.keys()].filter((p) => p.endsWith("Podfile.lock"));
        return [...map.keys()].filter((p) => p.endsWith("Package.resolved"));
      },
    };
    const fake = await parseIosDependencies(fakeReader);

    expect(Object.fromEntries(fake.dependencies)).toEqual(Object.fromEntries(local.dependencies));
    expect([...fake.allCoordinates].sort()).toEqual([...local.allCoordinates].sort());
    expect(fake.coverage).toEqual(local.coverage);
    expect(fake.hasLockfile).toBe(local.hasLockfile);
  });
});

function fakeReaderFromFiles(files: Record<string, string>): RepoReader {
  return {
    async readFile(path: string) {
      return files[path];
    },
    async glob(patterns: string | string[]) {
      const list = Array.isArray(patterns) ? patterns : [patterns];
      if (list.some((p) => p.includes("Podfile.lock"))) return Object.keys(files).filter((f) => f.endsWith("Podfile.lock"));
      return Object.keys(files).filter((f) => f.endsWith("Package.resolved"));
    },
  };
}

describe("parseIosDependencies — edge cases via a fake in-memory reader", () => {
  it("parses the older Package.resolved v1 shape (object.pins / repositoryURL)", async () => {
    const content = JSON.stringify({
      object: {
        pins: [
          {
            package: "Alamofire",
            repositoryURL: "https://github.com/Alamofire/Alamofire.git",
            state: { branch: null, revision: "abc", version: "5.8.0" },
          },
        ],
      },
      version: 1,
    });
    const reader = fakeReaderFromFiles({ "Package.resolved": content });
    const { dependencies } = await parseIosDependencies(reader);
    expect(dependencies.get("github.com/Alamofire/Alamofire")).toBe("5.8.0");
  });

  it("normalizes an SSH-style git URL (git@github.com:owner/repo.git) to the same id as the HTTPS form", async () => {
    const content = JSON.stringify({
      pins: [{ identity: "x", kind: "remoteSourceControl", location: "git@github.com:apple/swift-nio.git", state: { version: "2.41.0" } }],
      version: 2,
    });
    const reader = fakeReaderFromFiles({ "Package.resolved": content });
    const { dependencies } = await parseIosDependencies(reader);
    expect(dependencies.get("github.com/apple/swift-nio")).toBe("2.41.0");
  });

  it("handles a location with no .git suffix", async () => {
    const content = JSON.stringify({
      pins: [{ identity: "x", kind: "remoteSourceControl", location: "https://github.com/apple/swift-nio", state: { version: "2.41.0" } }],
      version: 2,
    });
    const reader = fakeReaderFromFiles({ "Package.resolved": content });
    const { dependencies } = await parseIosDependencies(reader);
    expect(dependencies.get("github.com/apple/swift-nio")).toBe("2.41.0");
  });

  it("returns empty results gracefully for invalid JSON instead of throwing", async () => {
    const reader = fakeReaderFromFiles({ "Package.resolved": "{ not valid json" });
    const { dependencies, allCoordinates } = await parseIosDependencies(reader);
    expect(dependencies.size).toBe(0);
    expect(allCoordinates.size).toBe(0);
  });

  it("does not parse a nested subspec-dependency line (4+ space indent) as its own top-level pod — that line only declares a version constraint, the subspec gets its own top-level entry elsewhere", async () => {
    const content = `PODS:\n  - SDWebImage (5.18.0):\n    - SDWebImage/Core (= 5.18.0)\n  - SDWebImage/Core (5.18.0)\n\nDEPENDENCIES:\n  - SDWebImage\n`;
    const reader = fakeReaderFromFiles({ "Podfile.lock": content });
    const { allCoordinates } = await parseIosDependencies(reader);
    expect(allCoordinates.has("SDWebImage")).toBe(true);
    expect(allCoordinates.has("SDWebImage/Core")).toBe(true);
  });

  it("stops parsing pods once it reaches the DEPENDENCIES: section", async () => {
    const content = `PODS:\n  - Alamofire (5.8.0)\n\nDEPENDENCIES:\n  - Alamofire\n\nSPEC CHECKSUMS:\n  Alamofire: abc123\n`;
    const reader = fakeReaderFromFiles({ "Podfile.lock": content });
    const { allCoordinates } = await parseIosDependencies(reader);
    expect(allCoordinates.size).toBe(1);
    expect(allCoordinates.has("Alamofire")).toBe(true);
  });

  it("reports hasLockfile: false and empty results when neither file exists", async () => {
    const reader = fakeReaderFromFiles({});
    const result = await parseIosDependencies(reader);
    expect(result).toEqual({ dependencies: new Map(), hasLockfile: false, coverage: { resolved: 0, total: 0 }, allCoordinates: new Set() });
  });
});
