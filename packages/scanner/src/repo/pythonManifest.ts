import { join, dirname } from "node:path/posix";
import type { RepoReader } from "@readiness/core";

const PIN_PATTERN = /^([A-Za-z0-9][A-Za-z0-9_.\-]*)\s*==\s*([A-Za-z0-9_.\-]+)/;
const INCLUDE_PATTERN = /^(?:-r|--requirement|-c|--constraint)\s+(.+)$/;

/**
 * Parses requirements*.txt (exact pins), uv.lock/poetry.lock (fully
 * resolved versions), and pyproject.toml's PEP 621 `dependencies` array
 * (exact pins only) into one merged map. Lockfiles are parsed first and
 * win on a name collision — they're a fully resolved install, the most
 * trustworthy source available, same reasoning as npm's
 * package-lock.json-over-package.json-ranges preference in
 * buildRepoHandle.ts. Deliberately skips unpinned ranges (>=, ~=, ^, bare
 * names) and git+/URL deps everywhere, since a range can't be sensibly
 * queried against OSV without picking a version — same policy as the
 * original requirements.txt-only parser this replaced. Confirmed live
 * against a real repo (Perseus-Computing-LLC/ledger) that declares its
 * only dependency as a range in pyproject.toml with no requirements.txt
 * at all — invisible to dependency-cves before this, despite its uv.lock
 * having 26 fully resolved packages sitting right next to it.
 */
export async function parsePythonRequirements(reader: RepoReader): Promise<Map<string, string>> {
  const versions = new Map<string, string>();

  const lockFiles = await reader.glob(["**/uv.lock", "**/poetry.lock"]);
  for (const relPath of lockFiles) {
    const content = await reader.readFile(relPath);
    if (content) parseLockPackages(content, versions);
  }

  const requirementsFiles = await reader.glob(["**/requirements*.txt"]);
  for (const relPath of requirementsFiles) {
    await parseFile(reader, relPath, versions, 0);
  }

  const pyprojectFiles = await reader.glob(["**/pyproject.toml"]);
  for (const relPath of pyprojectFiles) {
    const content = await reader.readFile(relPath);
    if (content) parsePyprojectDependencies(content, versions);
  }

  return versions;
}

/**
 * uv.lock and poetry.lock both lay out resolved packages as a flat
 * array-of-tables: `[[package]]` followed by `name = "..."` / `version =
 * "..."` lines. A full TOML parser is overkill for the two scalar fields
 * needed here — this walks line by line, only capturing name/version while
 * inside a `[[package]]` block, and resets on any other `[...]` table
 * header (e.g. the per-package `[[package.dependencies]]`-style or
 * `source = {...}` lines don't reset it since they aren't table headers,
 * but a later `[[package]]` correctly starts the next one).
 */
function parseLockPackages(content: string, versions: Map<string, string>): void {
  let inPackageBlock = false;
  let pendingName: string | undefined;

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "[[package]]") {
      inPackageBlock = true;
      pendingName = undefined;
      continue;
    }
    if (/^\[.*\]$/.test(line)) {
      inPackageBlock = false;
      continue;
    }
    if (!inPackageBlock) continue;

    const nameMatch = /^name\s*=\s*"([^"]+)"/.exec(line);
    if (nameMatch) {
      pendingName = nameMatch[1].toLowerCase();
      continue;
    }
    const versionMatch = /^version\s*=\s*"([^"]+)"/.exec(line);
    if (versionMatch && pendingName && !versions.has(pendingName)) {
      versions.set(pendingName, versionMatch[1]);
    }
  }
}

/**
 * Extracts exact `==` pins from PEP 621's `[project] dependencies = [...]`
 * array — each item is a PEP 508 string, the same syntax as a
 * requirements.txt line, so it's run through the identical PIN_PATTERN/
 * extras/markers logic as parseFile below. Only the top-level `[project]`
 * table's `dependencies` key is read — `[project.optional-dependencies]`
 * groups (extras) are a table-of-arrays under a different key per group,
 * not a single `dependencies` array, and are deliberately out of scope
 * here since they aren't installed by default. Line-based scan, not a real
 * TOML parser: handles the standard single-array-across-N-lines shape
 * every real pyproject.toml uses.
 */
function parsePyprojectDependencies(content: string, versions: Map<string, string>): void {
  let capturing = false;

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!capturing) {
      const start = /^dependencies\s*=\s*\[/.exec(line);
      if (!start) continue;
      capturing = true;
      collectPins(line.slice(start[0].length), versions);
      if (line.includes("]")) capturing = false;
      continue;
    }
    collectPins(line, versions);
    if (line.includes("]")) capturing = false;
  }
}

function collectPins(segment: string, versions: Map<string, string>): void {
  const stringPattern = /"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = stringPattern.exec(segment))) {
    const withoutMarkers = m[1].split(";")[0].trim();
    const withoutExtras = withoutMarkers.replace(/\[[^\]]*\]/, "");
    const match = PIN_PATTERN.exec(withoutExtras);
    if (!match) continue;
    const name = match[1].trim().toLowerCase();
    const version = match[2].trim();
    if (!versions.has(name)) versions.set(name, version);
  }
}

async function parseFile(reader: RepoReader, relPath: string, versions: Map<string, string>, depth: number): Promise<void> {
  const content = await reader.readFile(relPath);
  if (!content) return;

  const fileDir = dirname(relPath);

  for (const rawLine of content.split("\n")) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;

    const includeMatch = INCLUDE_PATTERN.exec(line);
    if (includeMatch) {
      if (depth === 0) {
        const includedRel = join(fileDir, includeMatch[1].trim());
        await parseFile(reader, includedRel, versions, depth + 1);
      }
      continue;
    }

    if (line.startsWith("-") || line.includes("://")) continue; // other pip flags, git+/URL deps

    const withoutMarkers = line.split(";")[0].trim();
    const withoutExtras = withoutMarkers.replace(/\[[^\]]*\]/, "");
    const match = PIN_PATTERN.exec(withoutExtras);
    if (!match) continue;

    const name = match[1].trim().toLowerCase();
    const version = match[2].trim();
    if (!versions.has(name)) versions.set(name, version);
  }
}

function stripComment(line: string): string {
  const idx = line.indexOf("#");
  if (idx === -1) return line;
  // only treat as a comment if it's at the start of a token (preceded by
  // whitespace or start-of-line) — avoids mangling anything unusual in a URL
  if (idx === 0 || /\s/.test(line[idx - 1])) return line.slice(0, idx);
  return line;
}
