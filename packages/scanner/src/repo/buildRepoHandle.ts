import type { RepoHandle, RepoReader, ResolvedDependencyVersion } from "@readiness/core";
import { parseLockfileResolvedVersions } from "./lockfile.js";
import { parsePythonRequirements } from "./pythonManifest.js";
import { parseMavenDependencies } from "./mavenManifest.js";
import { parseNugetDependencies } from "./nugetManifest.js";
import { parseCargoDependencies } from "./cargoManifest.js";
import { parseGradleDependencies } from "./gradleManifest.js";
import { parseIosDependencies } from "./iosManifest.js";

/** The one place that assembles a full RepoHandle from any RepoReader — local fs, zip upload, or (future) GitHub. */
export async function buildRepoHandleFromReader(reader: RepoReader, rootDir: string): Promise<RepoHandle> {
  const packageJsonRaw = await reader.readFile("package.json");
  const packageJson = packageJsonRaw ? safeJsonParse(packageJsonRaw) : {};

  const lockfileRaw = await reader.readFile("package-lock.json");
  const resolvedDependencyVersions = lockfileRaw
    ? parseLockfileResolvedVersions(lockfileRaw)
    : fallbackVersionsFromPackageJson(packageJson);

  const pythonRequirements = await parsePythonRequirements(reader);
  const {
    dependencies: mavenDependencies,
    coverage: mavenResolutionCoverage,
    allCoordinates: mavenAllCoordinates,
  } = await parseMavenDependencies(reader);
  const {
    dependencies: nugetDependencies,
    coverage: nugetResolutionCoverage,
    allCoordinates: nugetAllCoordinates,
  } = await parseNugetDependencies(reader);
  const {
    dependencies: cargoDependencies,
    hasLockfile: cargoHasLockfile,
    coverage: cargoResolutionCoverage,
    allCoordinates: cargoAllCoordinates,
  } = await parseCargoDependencies(reader);
  const {
    dependencies: gradleDependencies,
    hasLockfile: gradleHasLockfile,
    coverage: gradleResolutionCoverage,
    allCoordinates: gradleAllCoordinates,
  } = await parseGradleDependencies(reader);
  const {
    dependencies: iosDependencies,
    hasLockfile: iosHasLockfile,
    coverage: iosResolutionCoverage,
    allCoordinates: iosAllCoordinates,
  } = await parseIosDependencies(reader);

  return {
    ...reader,
    rootDir,
    packageJson,
    resolvedDependencyVersions,
    pythonRequirements,
    mavenDependencies,
    mavenResolutionCoverage,
    mavenAllCoordinates,
    nugetDependencies,
    nugetResolutionCoverage,
    nugetAllCoordinates,
    cargoDependencies,
    cargoHasLockfile,
    cargoResolutionCoverage,
    cargoAllCoordinates,
    gradleDependencies,
    gradleHasLockfile,
    gradleResolutionCoverage,
    gradleAllCoordinates,
    iosDependencies,
    iosHasLockfile,
    iosResolutionCoverage,
    iosAllCoordinates,
  };
}

function fallbackVersionsFromPackageJson(packageJson: Record<string, unknown>): Map<string, ResolvedDependencyVersion[]> {
  // No lockfile: fall back to package.json ranges. Findings derived from
  // these should be marked lower-confidence by the calling check, since a
  // range like "^4.17.15" is not the actually-installed version. No `path`
  // — there's no lockfile to point at.
  const versions = new Map<string, ResolvedDependencyVersion[]>();
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object") {
      for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
        if (typeof range === "string") {
          versions.set(name, [{ version: range.replace(/^[\^~>=<]+/, "") }]);
        }
      }
    }
  }
  return versions;
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
