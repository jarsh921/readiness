import { describe, it, expect, vi } from "vitest";
import type { RepoHandle } from "@readiness/core";
import { queryOsvForDependencies } from "../../osv/client.js";

vi.mock("../../osv/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../osv/client.js")>();
  return { ...actual, queryOsvForDependencies: vi.fn() };
});

const queryOsvForDependenciesMock = vi.mocked(queryOsvForDependencies);

const { dependencyCvesCheck } = await import("./dependencyCves.js");

function fakeRepo(overrides: Partial<RepoHandle> = {}): RepoHandle {
  return {
    rootDir: "acme/widgets",
    async readFile(path: string) {
      return path === "package-lock.json" ? "{}" : undefined;
    },
    async glob() {
      return [];
    },
    packageJson: {},
    resolvedDependencyVersions: new Map([["nanoid", "5.1.5"]]),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    ...overrides,
  };
}

describe("dependencyCvesCheck", () => {
  it("folds a known fixedVersion into the finding's detail and guidance text", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      {
        packageName: "nanoid",
        version: "5.1.5",
        vulnerabilities: [{ id: "GHSA-28wg-ghj8-5hjv", severity: "HIGH", fixedVersion: "5.1.16" }],
      },
    ]);

    const findings = await dependencyCvesCheck.run({ repo: fakeRepo() });

    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toBe("OSV.dev lists: GHSA-28wg-ghj8-5hjv (patched in 5.1.16).");
    expect(findings[0].remediation.guidance).toContain("GHSA-28wg-ghj8-5hjv (patched in 5.1.16)");
  });

  it("falls back to the bare id when no fixedVersion is known, same as before this feature existed", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "nanoid", version: "5.1.5", vulnerabilities: [{ id: "GHSA-unknown-fix", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({ repo: fakeRepo() });

    expect(findings[0].detail).toBe("OSV.dev lists: GHSA-unknown-fix.");
  });

  it("annotates each vulnerability independently when a package has a mix of known and unknown fixes", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      {
        packageName: "nanoid",
        version: "5.1.5",
        vulnerabilities: [
          { id: "GHSA-known", severity: "HIGH", fixedVersion: "5.1.16" },
          { id: "GHSA-unknown", severity: "MODERATE" },
        ],
      },
    ]);

    const findings = await dependencyCvesCheck.run({ repo: fakeRepo() });

    expect(findings[0].detail).toBe("OSV.dev lists: GHSA-known (patched in 5.1.16), GHSA-unknown.");
  });
});
