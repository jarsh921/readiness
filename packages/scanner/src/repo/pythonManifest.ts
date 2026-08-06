import { join, dirname } from "node:path/posix";
import type { RepoReader } from "@readiness/core";

const PIN_PATTERN = /^([A-Za-z0-9][A-Za-z0-9_.\-]*)\s*==\s*([A-Za-z0-9_.\-]+)/;
const INCLUDE_PATTERN = /^(?:-r|--requirement|-c|--constraint)\s+(.+)$/;

/**
 * Parses requirements*.txt for exact `name==X.Y.Z` pins only — deliberately
 * skips unpinned ranges (>=, ~=, bare names) and git+/URL deps, since a
 * range can't be sensibly queried against OSV without picking a version.
 * Strips [extras] and `; env markers` before matching. Follows one level
 * of -r/-c includes (relative to the including file's own directory).
 *
 * Include-path math uses node:path/posix (not node:path) since relPaths
 * here are always forward-slash — from globby's own convention for the
 * local reader, and from an in-memory zip reader's Map keys — never real
 * OS paths, so os-dependent join() would break on Windows.
 */
export async function parsePythonRequirements(reader: RepoReader): Promise<Map<string, string>> {
  const versions = new Map<string, string>();
  const files = await reader.glob(["**/requirements*.txt"]);

  for (const relPath of files) {
    await parseFile(reader, relPath, versions, 0);
  }

  return versions;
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
