export interface TomlPackageEntry {
  name: string;
  version: string;
  /** the block's `source` scalar field, when present (e.g. Cargo.lock's `"registry+https://..."` / `"git+https://..."`) — absent for local path deps, which never get a `source` line at all. */
  source?: string;
}

/**
 * Several lockfile formats (uv.lock, poetry.lock, Cargo.lock) lay out
 * resolved packages as a flat TOML array-of-tables: `[[package]]` followed
 * by scalar `name = "..."` / `version = "..."` / `source = "..."` lines. A
 * full TOML parser is overkill for the handful of scalar fields needed
 * here — this walks line by line, only capturing fields while inside a
 * `[[package]]` block, and flushes the accumulated entry whenever that
 * block ends (a later `[[package]]` header, any other `[...]` table
 * header, or end of file). Nested/inline-table lines inside a package
 * block (e.g. Cargo.lock's `dependencies = [ { name = "..." }, ... ]` or
 * uv.lock's `sdist = { url = "...", hash = "..." }`) don't match the
 * `^name\s*=` / `^version\s*=` / `^source\s*=` patterns (which require the
 * key to start the trimmed line, not appear nested inside braces/brackets
 * elsewhere on it) — so they're safely ignored rather than misread as the
 * block's own name/version/source.
 */
export function parseTomlPackageTable(content: string): TomlPackageEntry[] {
  const entries: TomlPackageEntry[] = [];
  let inPackageBlock = false;
  let pendingName: string | undefined;
  let pendingVersion: string | undefined;
  let pendingSource: string | undefined;

  const flush = () => {
    if (pendingName && pendingVersion) {
      entries.push({ name: pendingName, version: pendingVersion, source: pendingSource });
    }
    pendingName = undefined;
    pendingVersion = undefined;
    pendingSource = undefined;
  };

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "[[package]]") {
      flush();
      inPackageBlock = true;
      continue;
    }
    if (/^\[.*\]$/.test(line)) {
      flush();
      inPackageBlock = false;
      continue;
    }
    if (!inPackageBlock) continue;

    const nameMatch = /^name\s*=\s*"([^"]+)"/.exec(line);
    if (nameMatch) {
      pendingName = nameMatch[1];
      continue;
    }
    const versionMatch = /^version\s*=\s*"([^"]+)"/.exec(line);
    if (versionMatch) {
      pendingVersion = versionMatch[1];
      continue;
    }
    const sourceMatch = /^source\s*=\s*"([^"]+)"/.exec(line);
    if (sourceMatch) {
      pendingSource = sourceMatch[1];
    }
  }
  flush();

  return entries;
}
