import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { RepoReader } from "@readiness/core";
import { parseNugetDependencies } from "./nugetManifest.js";
import { createLocalRepoReader } from "./localRepoReader.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../fixtures/sample-dotnet");

describe("parseNugetDependencies", () => {
  it("resolves a PackageReference with an explicit Version attribute, root project wins over a different version in a nested project", async () => {
    const { dependencies } = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("Newtonsoft.Json")).toBe("12.0.1");
  });

  it("resolves a version-less PackageReference via Directory.Packages.props (Central Package Management)", async () => {
    const { dependencies } = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("Serilog")).toBe("3.1.1");
  });

  it("parses the nested <Version> child form, not just the Version= attribute form", async () => {
    const { dependencies } = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("Moq")).toBe("4.20.70");
  });

  it("resolves a version-less PackageReference declared only in a nested project via the shared root Directory.Packages.props", async () => {
    const { dependencies } = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("xunit")).toBe("2.4.0");
  });

  it("does not mistake <ProjectReference> (a reference to another .csproj, not a NuGet package) for a PackageReference", async () => {
    const { allCoordinates } = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect([...allCoordinates].some((name) => name.includes("MyApp.csproj"))).toBe(false);
  });

  it("tracks every distinct package name in allCoordinates regardless of resolution", async () => {
    const { allCoordinates } = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(allCoordinates).toEqual(new Set(["Newtonsoft.Json", "Serilog", "xunit", "Moq"]));
  });

  it("coverage reflects total distinct packages seen, all resolved in this fixture", async () => {
    const { coverage } = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(coverage).toEqual({ resolved: 4, total: 4 });
  });

  it("DI refactor parity: a fake in-memory RepoReader over the same fixture content produces identical output to the real local-fs reader", async () => {
    const local = await parseNugetDependencies(createLocalRepoReader(FIXTURE_ROOT));

    const fakeReader = await buildFakeReaderFromFixture(FIXTURE_ROOT, ["MyApp.csproj", "Directory.Packages.props", "MyApp.Tests/MyApp.Tests.csproj"]);
    const fake = await parseNugetDependencies(fakeReader);

    expect(Object.fromEntries(fake.dependencies)).toEqual(Object.fromEntries(local.dependencies));
    expect([...fake.allCoordinates].sort()).toEqual([...local.allCoordinates].sort());
    expect(fake.coverage).toEqual(local.coverage);
  });
});

/** Builds an in-memory RepoReader from real fixture files, standing in for a zip-backed reader in the parity test above. */
async function buildFakeReaderFromFixture(root: string, files: string[]): Promise<RepoReader> {
  const map = new Map<string, string>();
  for (const relPath of files) {
    map.set(relPath, await readFile(join(root, relPath), "utf-8"));
  }
  return {
    async readFile(path: string) {
      return map.get(path);
    },
    async glob(patterns: string | string[]) {
      const list = Array.isArray(patterns) ? patterns : [patterns];
      if (list.some((p) => p.includes("Directory.Packages.props"))) {
        return [...map.keys()].filter((p) => p.endsWith("Directory.Packages.props"));
      }
      return [...map.keys()].filter((p) => p.endsWith(".csproj"));
    },
  };
}
