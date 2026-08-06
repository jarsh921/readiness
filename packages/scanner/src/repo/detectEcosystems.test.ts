import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { isMatch } from "micromatch";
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
      return files.filter((f) => isMatch(f, patterns));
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

  it("detects maven from a pom.xml at any depth, excluding target/ (fixtures/sample-maven)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-maven")));
    expect(eco).toContain("maven");
  });

  it("DI parity: fake in-memory reader over the same npm fixture shape matches the local reader", async () => {
    const local = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-app")));
    const fake = await detectEcosystems(fakeReader(["package.json"]));
    expect(fake).toEqual(local);
  });

  it("detects maven/pip at any depth — a monorepo zipped at its root shouldn't blind these checks to a nested service", async () => {
    // Matches the depth mavenManifest.ts/pythonManifest.ts (the actual
    // dependency parsers) already search at — this check gating those
    // checks off despite real deps being found and parsed would be a
    // genuine false negative, not just a cosmetic mismatch.
    const twoLevelsDown = await detectEcosystems(fakeReader(["apps/backend/services/pom.xml"]));
    expect(twoLevelsDown).toContain("maven");

    const nestedPip = await detectEcosystems(fakeReader(["apps/api/requirements.txt"]));
    expect(nestedPip).toContain("pip");
  });

  it("returns no ecosystems for an empty repo", async () => {
    const eco = await detectEcosystems(fakeReader([]));
    expect(eco).toEqual([]);
  });
});
