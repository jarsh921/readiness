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
    resolvedDependencyVersions: new Map([["nanoid", [{ version: "5.1.5" }]]]),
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
    expect(findings[0].detail).toContain("OSV.dev lists: GHSA-28wg-ghj8-5hjv (patched in 5.1.16).");
    expect(findings[0].remediation.guidance).toContain("GHSA-28wg-ghj8-5hjv (patched in 5.1.16)");
  });

  it("falls back to the bare id when no fixedVersion is known, same as before this feature existed", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "nanoid", version: "5.1.5", vulnerabilities: [{ id: "GHSA-unknown-fix", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({ repo: fakeRepo() });

    expect(findings[0].detail).toContain("OSV.dev lists: GHSA-unknown-fix.");
  });

  it("notes the resolved node_modules path in detail/guidance when the version came from a transitive/nested copy", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "sharp", version: "0.34.5", vulnerabilities: [{ id: "GHSA-f88m-g3jw-g9cj", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map([["sharp", [{ version: "0.34.5", path: "node_modules/next/node_modules/sharp" }]]]),
      }),
    });

    expect(findings[0].detail).toContain("Resolved via `node_modules/next/node_modules/sharp`");
    expect(findings[0].remediation.guidance).toContain('add an "overrides" entry');
  });

  it("produces one finding per distinct resolved version when a package has multiple copies in the tree", async () => {
    queryOsvForDependenciesMock.mockImplementation(async (pairs) => {
      const entries = [...pairs];
      return entries.map(([packageName, version]) => ({
        packageName,
        version,
        vulnerabilities: [{ id: `GHSA-${version}`, severity: "HIGH" as const }],
      }));
    });

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map([
          [
            "sharp",
            [
              { version: "0.34.5", path: "node_modules/next/node_modules/sharp" },
              { version: "0.35.3", path: "node_modules/sharp" },
            ],
          ],
        ]),
      }),
    });

    expect(findings).toHaveLength(2);
    expect(findings.map((f) => f.id).sort()).toEqual([
      "security.dependency-cves:npm:sharp@0.34.5",
      "security.dependency-cves:npm:sharp@0.35.3",
    ]);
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

    expect(findings[0].detail).toContain("OSV.dev lists: GHSA-known (patched in 5.1.16), GHSA-unknown.");
  });

  it("reports npm findings at confidence 0.9 when resolved versions came from a real lockfile (any entry has a path)", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "nanoid", version: "5.1.5", vulnerabilities: [{ id: "GHSA-28wg-ghj8-5hjv", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({ resolvedDependencyVersions: new Map([["nanoid", [{ version: "5.1.5", path: "node_modules/nanoid" }]]]) }),
    });

    expect(findings[0].confidence).toBe(0.9);
    expect(findings[0].detail).not.toContain("No package-lock.json found");
  });

  it("lowers npm confidence and adds a note when no resolved entry has a path — regression: this used to re-read package-lock.json directly from the scanned repo root, which missed a workspace-root lockfile buildRepoHandle had already resolved versions from, producing a stale 'no lockfile found' note even when the versions themselves were accurate", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "nanoid", version: "5.1.5", vulnerabilities: [{ id: "GHSA-28wg-ghj8-5hjv", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({ resolvedDependencyVersions: new Map([["nanoid", [{ version: "5.1.5" }]]]) }),
    });

    expect(findings[0].confidence).toBe(0.5);
    expect(findings[0].detail).toContain("No package-lock.json found");
  });

  it("queries crates.io for a Cargo.lock-resolved dependency at confidence 0.9", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "time", version: "0.2.22", vulnerabilities: [{ id: "RUSTSEC-2020-0071", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        cargoDependencies: new Map([["time", "0.2.22"]]),
        cargoHasLockfile: true,
      }),
    });

    expect(queryOsvForDependenciesMock).toHaveBeenCalledWith(expect.anything(), "crates.io");
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("security.dependency-cves:crates.io:time@0.2.22");
    expect(findings[0].confidence).toBe(0.9);
    expect(findings[0].detail).toBe("OSV.dev lists: RUSTSEC-2020-0071.");
  });

  it("lowers confidence and adds a note when no Cargo.lock was found (manifest-only exact pin)", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "time", version: "0.2.22", vulnerabilities: [{ id: "RUSTSEC-2020-0071", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        cargoDependencies: new Map([["time", "0.2.22"]]),
        cargoHasLockfile: false,
      }),
    });

    expect(findings[0].confidence).toBe(0.5);
    expect(findings[0].detail).toContain("No Cargo.lock found");
  });

  it("emits a cargo-coverage-note finding when fewer directly-declared deps resolved than were seen", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        cargoDependencies: new Map([["once_cell", "1.19.0"]]),
        cargoResolutionCoverage: { resolved: 1, total: 3 },
      }),
    });

    const note = findings.find((f) => f.id === "security.dependency-cves:cargo-coverage-note");
    expect(note).toBeDefined();
    expect(note?.detail).toContain("Resolved 1 of 3");
  });

  it("does not emit a cargo-coverage-note when every directly-declared dependency resolved", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        cargoDependencies: new Map([["once_cell", "1.19.0"]]),
        cargoResolutionCoverage: { resolved: 1, total: 1 },
      }),
    });

    expect(findings.some((f) => f.id === "security.dependency-cves:cargo-coverage-note")).toBe(false);
  });

  it("queries Maven (Gradle uses the same Maven-coordinate registry) for a gradle.lockfile-resolved dependency at confidence 0.9", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "androidx.core:core-ktx", version: "1.13.1", vulnerabilities: [{ id: "GHSA-fake-example", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        gradleDependencies: new Map([["androidx.core:core-ktx", "1.13.1"]]),
        gradleHasLockfile: true,
      }),
    });

    expect(queryOsvForDependenciesMock).toHaveBeenCalledWith(expect.anything(), "Maven");
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("security.dependency-cves:Maven:androidx.core:core-ktx@1.13.1");
    expect(findings[0].confidence).toBe(0.9);
  });

  it("lowers confidence and adds a note when no gradle.lockfile was found (catalog/inline-resolved only)", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "androidx.core:core-ktx", version: "1.13.1", vulnerabilities: [{ id: "GHSA-fake-example", severity: "HIGH" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        gradleDependencies: new Map([["androidx.core:core-ktx", "1.13.1"]]),
        gradleHasLockfile: false,
      }),
    });

    expect(findings[0].confidence).toBe(0.6);
    expect(findings[0].detail).toContain("No gradle.lockfile found");
  });

  it("emits a Gradle-coverage-note finding when fewer directly-declared deps resolved than were seen", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        gradleDependencies: new Map([["androidx.core:core-ktx", "1.13.1"]]),
        gradleResolutionCoverage: { resolved: 1, total: 3 },
      }),
    });

    const note = findings.find((f) => f.id === "security.dependency-cves:gradle-coverage-note");
    expect(note).toBeDefined();
    expect(note?.detail).toContain("Resolved 1 of 3");
  });

  it("does not emit a gradle-coverage-note when every directly-declared dependency resolved", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        gradleDependencies: new Map([["androidx.core:core-ktx", "1.13.1"]]),
        gradleResolutionCoverage: { resolved: 1, total: 1 },
      }),
    });

    expect(findings.some((f) => f.id === "security.dependency-cves:gradle-coverage-note")).toBe(false);
  });

  it("queries SwiftURL for a Package.resolved-pinned SPM dependency, keyed by its git-source id rather than a short name", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([
      { packageName: "github.com/apple/swift-nio", version: "2.41.0", vulnerabilities: [{ id: "GHSA-7fj7-39wj-c64f", severity: "MODERATE" }] },
    ]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        iosDependencies: new Map([["github.com/apple/swift-nio", "2.41.0"]]),
      }),
    });

    expect(queryOsvForDependenciesMock).toHaveBeenCalledWith(expect.anything(), "SwiftURL");
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("security.dependency-cves:SwiftURL:github.com/apple/swift-nio@2.41.0");
    expect(findings[0].confidence).toBe(0.85);
  });

  it("emits an ios-coverage-note explaining CocoaPods pods aren't checkable at all, even when zero SPM dependencies exist", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        iosAllCoordinates: new Set(["Alamofire", "SDWebImage"]),
      }),
    });

    const note = findings.find((f) => f.id === "security.dependency-cves:ios-coverage-note");
    expect(note).toBeDefined();
    expect(note?.detail).toContain("CocoaPods pods");
    expect(note?.detail).toContain("no CocoaPods ecosystem");
  });

  it("emits an ios-coverage-note when an SPM pin has no resolved version (pinned to a branch/revision)", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        iosDependencies: new Map(),
        iosAllCoordinates: new Set(["github.com/example/branch-pinned"]),
        iosResolutionCoverage: { resolved: 0, total: 1 },
      }),
    });

    const note = findings.find((f) => f.id === "security.dependency-cves:ios-coverage-note");
    expect(note).toBeDefined();
  });

  it("does not emit an ios-coverage-note when every iOS dependency resolved (SPM-only, no CocoaPods)", async () => {
    queryOsvForDependenciesMock.mockResolvedValue([]);

    const findings = await dependencyCvesCheck.run({
      repo: fakeRepo({
        resolvedDependencyVersions: new Map(),
        iosDependencies: new Map([["github.com/apple/swift-nio", "2.41.0"]]),
        iosAllCoordinates: new Set(["github.com/apple/swift-nio"]),
      }),
    });

    expect(findings.some((f) => f.id === "security.dependency-cves:ios-coverage-note")).toBe(false);
  });
});
