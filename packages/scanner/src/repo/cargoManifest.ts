import type { RepoReader } from "@readiness/core";
import { parseTomlPackageTable } from "./tomlPackageTable.js";

export interface CargoParseResult {
  /** crate name -> resolved version. Every registry-sourced Cargo.lock entry when a lockfile exists (direct AND transitive — a vulnerable transitive crate is real risk too, same reasoning as npm's resolvedDependencyVersions), otherwise only the directly-declared crates with an explicit `=X.Y.Z` pin in some Cargo.toml. */
  dependencies: Map<string, string>;
  /** true when at least one Cargo.lock was found and used — mirrors npm's hasLockfile confidence split in dependencyCves.ts (a lockfile-backed version is real installed state; a manifest-only pin is not). */
  hasLockfile: boolean;
  /**
   * Of the crate names DIRECTLY declared in some Cargo.toml (excluding
   * path/git/workspace-deferred entries), how many ended up with a
   * resolved version vs. how many were seen. With a real Cargo.lock this
   * is naturally ~complete (the lock resolves every direct dependency) —
   * the gap this exists to surface is the no-lockfile case, where only
   * explicitly `=`-pinned entries resolve and everything else is an
   * unqueryable range. Mirrors nugetResolutionCoverage/mavenResolutionCoverage.
   */
  coverage: { resolved: number; total: number };
  /** ALL crate names seen across every Cargo.toml dependency table plus Cargo.lock, resolved or not — for presence checks like "is Sentry already referenced" */
  allCoordinates: Set<string>;
}

// Matches [dependencies], [dev-dependencies], [build-dependencies],
// [workspace.dependencies], and target-specific tables like
// [target.'cfg(unix)'.dependencies] — anything ending in one of the three
// dependency-kind suffixes, regardless of what prefixes it.
const DEPENDENCY_TABLE_HEADER = /^\[.*\.?(?:dev-|build-)?dependencies\]$/;
const TABLE_HEADER = /^\[.*\]$/;

/**
 * Parses Cargo.lock (preferred — a real, fully resolved lockfile, unlike
 * NuGet/Maven which have no lockfile equivalent) and falls back to
 * Cargo.toml's own dependency tables for explicit exact pins when no
 * lockfile is present. Cargo.lock is parsed first and wins on a name
 * collision, same lockfile-over-manifest-range precedence as
 * pythonManifest.ts's uv.lock/poetry.lock handling.
 *
 * Cargo.toml version strings (`serde = "1.0"`) are ranges by convention
 * (implicit caret) — NOT exact pins, so the manifest-only fallback here
 * only picks up an explicit `"=1.2.3"`-prefixed string or an inline
 * `{ version = "=1.2.3" }` table, mirroring requirements.txt/pyproject.toml's
 * same "only `==`/`=`, never a bare range" policy elsewhere in this codebase.
 *
 * Path (`{ path = "../foo" }`), git (`{ git = "..." }`), and
 * (`{ workspace = true }`, which defers to the workspace root's own
 * [workspace.dependencies] table this doesn't resolve) dependencies are
 * excluded entirely — not real external crates.io releases to query OSV
 * against, same reasoning as nugetManifest.ts excluding <ProjectReference>.
 */
export async function parseCargoDependencies(reader: RepoReader): Promise<CargoParseResult> {
  const dependencies = new Map<string, string>();
  const allCoordinates = new Set<string>();

  const lockFiles = await reader.glob(["**/Cargo.lock"]);
  const hasLockfile = lockFiles.length > 0;
  for (const relPath of lockFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    for (const entry of parseTomlPackageTable(content)) {
      if (!entry.source?.startsWith("registry+")) continue; // local workspace member or git dep, not a real crates.io release
      allCoordinates.add(entry.name);
      if (!dependencies.has(entry.name)) dependencies.set(entry.name, entry.version);
    }
  }

  const manifestFiles = await reader.glob(["**/Cargo.toml"]);
  manifestFiles.sort((a, b) => pathDepth(a) - pathDepth(b)); // root-first, deterministic — same reasoning as parseMavenDependencies/parseNugetDependencies

  const directlyDeclared = new Map<string, string | undefined>();
  for (const relPath of manifestFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    for (const ref of parseCargoToml(content)) {
      allCoordinates.add(ref.name);
      if (directlyDeclared.has(ref.name)) continue; // already seen from an earlier (root-first) manifest
      directlyDeclared.set(ref.name, ref.version);
    }
  }

  for (const [name, version] of directlyDeclared) {
    if (dependencies.has(name)) continue; // Cargo.lock already resolved this one, it wins
    if (version !== undefined) dependencies.set(name, version);
  }

  const directResolvedCount = [...directlyDeclared.keys()].filter((name) => dependencies.has(name)).length;
  return {
    dependencies,
    hasLockfile,
    coverage: { resolved: directResolvedCount, total: directlyDeclared.size },
    allCoordinates,
  };
}

function pathDepth(relPath: string): number {
  return relPath.split(/[/\\]/).length;
}

interface RawCargoRef {
  name: string;
  /** literal exact version, only when explicitly `=`-pinned; undefined for a range/path/workspace entry that's still a real external dependency (counted in coverage's total, just unresolved) */
  version?: string;
}

/** Walks a Cargo.toml, collecting every entry from [dependencies]/[dev-dependencies]/[build-dependencies]-shaped tables. Line-based, not a real TOML parser — same posture as this codebase's other hand-rolled TOML scanners. */
function parseCargoToml(content: string): RawCargoRef[] {
  const out: RawCargoRef[] = [];
  let inDependencyTable = false;

  for (const rawLine of content.split("\n")) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;

    if (TABLE_HEADER.test(line)) {
      inDependencyTable = DEPENDENCY_TABLE_HEADER.test(line);
      continue;
    }
    if (!inDependencyTable) continue;

    const entry = parseDependencyLine(line);
    if (entry) out.push(entry);
  }

  return out;
}

function parseDependencyLine(line: string): RawCargoRef | undefined {
  const stringMatch = /^([A-Za-z0-9_.\-]+)\s*=\s*"([^"]*)"/.exec(line);
  if (stringMatch) {
    const name = stringMatch[1];
    const value = stringMatch[2];
    return { name, version: value.startsWith("=") ? value.slice(1) : undefined };
  }

  const inlineTableMatch = /^([A-Za-z0-9_.\-]+)\s*=\s*\{(.*)\}\s*$/.exec(line);
  if (inlineTableMatch) {
    const name = inlineTableMatch[1];
    const body = inlineTableMatch[2];
    if (/\b(?:path|git)\s*=/.test(body)) return undefined; // internal/external-source dep, not a real crates.io release
    if (/\bworkspace\s*=\s*true\b/.test(body)) return { name, version: undefined }; // deferred to [workspace.dependencies], not resolved here

    const versionMatch = /\bversion\s*=\s*"([^"]*)"/.exec(body);
    const value = versionMatch?.[1];
    return { name, version: value?.startsWith("=") ? value.slice(1) : undefined };
  }

  return undefined;
}

function stripComment(line: string): string {
  const idx = line.indexOf("#");
  if (idx === -1) return line;
  if (idx === 0 || /\s/.test(line[idx - 1])) return line.slice(0, idx);
  return line;
}
