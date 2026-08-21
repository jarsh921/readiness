import { access, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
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

  const ownLockfile = await reader.readFile("package-lock.json");
  const resolvedDependencyVersions = ownLockfile
    ? parseLockfileResolvedVersions(ownLockfile)
    : await resolveVersionsFromWorkspaceRoot(rootDir, packageJson);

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

// npm/yarn workspaces keep exactly one lockfile at the workspace ROOT, not
// one per member package — a scan of an individual member (e.g. --repo
// apps/hosted in a monorepo) finds no package-lock.json of its own, and
// used to silently fall back to package.json's version RANGE floor instead
// of the actually-resolved/installed version, which is a real
// false-positive risk for the CVE check (a wide range like "^15.0.3" can
// have a vulnerable floor while the version the lockfile actually pins is
// fully patched). Found live dogfooding this scanner against its own
// monorepo: the "next" CVE finding cited ~30 GHSAs all patched by 15.5.21,
// while the real lockfile-pinned version was 15.5.22 — already safe.
//
// Walks up looking for a lockfile, but only as far as the nearest `.git`
// boundary (inclusive) — same reasoning as the CI-fix scaffolder's
// findGitRoot: a zip upload or GitHub-fetched repo extracted to a fresh
// temp directory has no real `.git` ancestry above it at all, so this
// safely no-ops there instead of risking picking up an unrelated lockfile
// from whatever directory a temp extraction happened to land in.
async function resolveVersionsFromWorkspaceRoot(rootDir: string, packageJson: Record<string, unknown>): Promise<Map<string, ResolvedDependencyVersion[]>> {
  let dir = rootDir;
  for (;;) {
    const lockfilePath = join(dir, "package-lock.json");
    if (dir !== rootDir && (await pathExists(lockfilePath))) {
      const content = await readFile(lockfilePath, "utf-8").catch(() => undefined);
      if (content) {
        const workspaceRelativePath = relative(dir, rootDir).split("\\").join("/");
        return filterToWorkspaceMember(parseLockfileResolvedVersions(content), workspaceRelativePath);
      }
      break;
    }
    if (await pathExists(join(dir, ".git"))) break; // don't search past the git root
    const parent = dirname(dir);
    if (parent === dir) break; // hit the filesystem root
    dir = parent;
  }
  return fallbackVersionsFromPackageJson(packageJson);
}

// A workspace-root lockfile pins versions for every member package, not
// just the one being scanned. For each package name, prefer THIS member's
// own nested node_modules copy (path prefixed with its workspace path) if
// one exists — Node's module resolution finds the nearest node_modules
// first, so a nested override always shadows anything hoisted at the
// lockfile root. Only fall back to a hoisted/shared root entry (no
// workspace prefix at all) when the member has no override of its own.
//
// Found live: an earlier version of this filter kept BOTH simultaneously
// whenever both existed, which resurrected the exact false positive this
// whole fallback was meant to fix — apps/hosted's own next@15.5.22 (its
// real, resolved, already-patched version) got reported ALONGSIDE the
// unrelated root-hoisted next@14.2.35 (belonging to a different sibling
// package apps/hosted's own imports never actually reach), reintroducing a
// vulnerability that doesn't apply to this project.
function filterToWorkspaceMember(versions: Map<string, ResolvedDependencyVersion[]>, workspaceRelativePath: string): Map<string, ResolvedDependencyVersion[]> {
  const prefix = `${workspaceRelativePath}/node_modules/`;
  const filtered = new Map<string, ResolvedDependencyVersion[]>();
  for (const [name, entries] of versions) {
    const memberOwn = entries.filter((e) => e.path?.startsWith(prefix));
    if (memberOwn.length > 0) {
      filtered.set(name, memberOwn);
      continue;
    }
    const hoisted = entries.filter((e) => !e.path || !e.path.includes("/node_modules/"));
    if (hoisted.length > 0) filtered.set(name, hoisted);
  }
  return filtered;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
