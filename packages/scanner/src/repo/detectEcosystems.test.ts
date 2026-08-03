import { describe, expect, it } from "vitest";
import { join } from "node:path";
import type { RepoReader } from "@readiness/core";
import { detectEcosystems } from "./detectEcosystems.js";
import { createLocalRepoReader } from "./localRepoReader.js";

const FIXTURES = join(import.meta.dirname, "../../../../fixtures");

function fakeReader(files: string[]): RepoReader {
  return {
    async readFile() {
      return undefined;
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      // simple exact-match glob stand-in: only the literal patterns this module actually issues
      const matched = new Set<string>();
      for (const p of patterns) {
        if (p === "*/pom.xml") {
          for (const f of files) {
            const parts = f.split("/");
            if (parts.length === 2 && parts[1] === "pom.xml") matched.add(f);
          }
        } else if (files.includes(p)) {
          matched.add(p);
        }
      }
      return [...matched];
    },
  };
}

describe("detectEcosystems", () => {
  it("detects npm from a root package.json (fixtures/sample-app)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-app")));
    expect(eco).toContain("npm");
  });

  it("detects pip from a root requirements.txt (fixtures/sample-python)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-python")));
    expect(eco).toContain("pip");
  });

  it("detects maven from root + one-level-down pom.xml, excluding target/ (fixtures/sample-maven)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-maven")));
    expect(eco).toContain("maven");
  });

  it("DI parity: fake in-memory reader over the same npm fixture shape matches the local reader", async () => {
    const local = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-app")));
    const fake = await detectEcosystems(fakeReader(["package.json"]));
    expect(fake).toEqual(local);
  });

  it("DI parity: maven detected one level down, not two", async () => {
    const oneLevelDown = await detectEcosystems(fakeReader(["module-a/pom.xml"]));
    expect(oneLevelDown).toContain("maven");

    const twoLevelsDown = await detectEcosystems(fakeReader(["nested/module-a/pom.xml"]));
    expect(twoLevelsDown).not.toContain("maven");
  });

  it("returns no ecosystems for an empty repo", async () => {
    const eco = await detectEcosystems(fakeReader([]));
    expect(eco).toEqual([]);
  });
});
