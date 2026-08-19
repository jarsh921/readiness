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

  it("detects pip from a pyproject.toml-only project with no requirements.txt — regression for a real gap found live against Perseus-Computing-LLC/ledger", async () => {
    const eco = await detectEcosystems(fakeReader(["pyproject.toml"]));
    expect(eco).toContain("pip");
  });

  it("detects maven from a pom.xml at any depth, excluding target/ (fixtures/sample-maven)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-maven")));
    expect(eco).toContain("maven");
  });

  it("detects dotnet from a .csproj at any depth (fixtures/sample-dotnet)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-dotnet")));
    expect(eco).toContain("dotnet");
  });

  it("detects cargo from a Cargo.toml at any depth (fixtures/sample-rust)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-rust")));
    expect(eco).toContain("cargo");
  });

  it("detects gradle from a build.gradle.kts at any depth (fixtures/sample-gradle)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-gradle")));
    expect(eco).toContain("gradle");
  });

  it("detects gradle from a Groovy build.gradle, not just the Kotlin DSL variant", async () => {
    const eco = await detectEcosystems(fakeReader(["build.gradle"]));
    expect(eco).toContain("gradle");
  });

  it("detects ios from a Podfile and a Package.resolved (fixtures/sample-ios)", async () => {
    const eco = await detectEcosystems(createLocalRepoReader(join(FIXTURES, "sample-ios")));
    expect(eco).toContain("ios");
  });

  it("detects ios from just an .xcodeproj, with no Podfile/Package.swift at all", async () => {
    const eco = await detectEcosystems(fakeReader(["MyApp.xcodeproj/project.pbxproj"]));
    expect(eco).toContain("ios");
  });

  it("detects ios from just an .xcworkspace", async () => {
    const eco = await detectEcosystems(fakeReader(["MyApp.xcworkspace/contents.xcworkspacedata"]));
    expect(eco).toContain("ios");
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

    // dotnet has no fixed root-level filename the way package.json/pom.xml
    // do — a solution's projects commonly live entirely in subdirectories —
    // so recursive detection matters even more here than for the others.
    const nestedCsproj = await detectEcosystems(fakeReader(["src/MyApp/MyApp.csproj"]));
    expect(nestedCsproj).toContain("dotnet");

    // Cargo workspace members commonly have no Cargo.toml at the true root
    // either — same reasoning as dotnet, just for crates instead of projects.
    const nestedCargo = await detectEcosystems(fakeReader(["crates/my-lib/Cargo.toml"]));
    expect(nestedCargo).toContain("cargo");

    // Gradle multi-module projects are the norm, not the exception — a
    // module's build.gradle.kts commonly has no counterpart at the true
    // repo root either.
    const nestedGradle = await detectEcosystems(fakeReader(["app/build.gradle.kts"]));
    expect(nestedGradle).toContain("gradle");
  });

  it("returns no ecosystems for an empty repo", async () => {
    const eco = await detectEcosystems(fakeReader([]));
    expect(eco).toEqual([]);
  });
});
