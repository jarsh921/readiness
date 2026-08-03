import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { RepoReader } from "@readiness/core";
import { parseMavenDependencies } from "./mavenManifest.js";
import { createLocalRepoReader } from "./localRepoReader.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../fixtures/sample-maven");

describe("parseMavenDependencies", () => {
  it("resolves a dependency via a root-declared property (cross-file fallback)", async () => {
    const { dependencies } = await parseMavenDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("org.apache.httpcomponents:httpclient")).toBe("4.5.13");
  });

  it("resolves a literal version with no property involved", async () => {
    const { dependencies } = await parseMavenDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("com.fasterxml.jackson.core:jackson-databind")).toBe("2.15.2");
  });

  it("resolves a property LOCAL to the dependency's own POM, not the root's same-named property (regression: flat global merge would return 2.0.0)", async () => {
    const { dependencies } = await parseMavenDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("com.example:shared-lib")).toBe("3.0.0");
  });

  it("leaves a version-less (BOM-managed) dependency unresolved and reflects it in coverage", async () => {
    const { dependencies, coverage } = await parseMavenDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.has("org.springframework.boot:spring-boot-starter-web")).toBe(false);
    expect(coverage.resolved).toBeLessThan(coverage.total);
  });

  it("still tracks the version-less dependency's coordinate in allCoordinates (for presence checks like the Spring gate)", async () => {
    const { allCoordinates } = await parseMavenDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(allCoordinates.has("org.springframework.boot:spring-boot-starter-web")).toBe(true);
  });

  it("excludes pom.xml files under target/ (decoy build output)", async () => {
    const { allCoordinates } = await parseMavenDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(allCoordinates.has("decoy.group:decoy-artifact")).toBe(false);
  });

  it("DI refactor parity: a fake in-memory RepoReader over the same fixture content produces identical output to the real local-fs reader", async () => {
    const local = await parseMavenDependencies(createLocalRepoReader(FIXTURE_ROOT));

    const fakeReader = await buildFakeReaderFromFixture(FIXTURE_ROOT, ["pom.xml", "module-a/pom.xml", "module-b/pom.xml"]);
    const fake = await parseMavenDependencies(fakeReader);

    expect(Object.fromEntries(fake.dependencies)).toEqual(Object.fromEntries(local.dependencies));
    expect([...fake.allCoordinates].sort()).toEqual([...local.allCoordinates].sort());
    expect(fake.coverage).toEqual(local.coverage);
  });
});

/** Builds an in-memory RepoReader from real fixture files (deliberately excluding target/pom.xml, same as the local reader's hard-excludes), standing in for a zip-backed reader in the parity test above. */
async function buildFakeReaderFromFixture(root: string, files: string[]): Promise<RepoReader> {
  const map = new Map<string, string>();
  for (const relPath of files) {
    map.set(relPath, await readFile(join(root, relPath), "utf-8"));
  }
  return {
    async readFile(path: string) {
      return map.get(path);
    },
    async glob() {
      return [...map.keys()];
    },
  };
}
