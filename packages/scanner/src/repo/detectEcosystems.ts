import type { Ecosystem, RepoReader } from "@readiness/core";

/**
 * Cheap, bounded existence checks — NOT the deeper glob used for actual
 * dependency parsing. Python is deliberately requirements*.txt-only (not
 * pyproject.toml): detecting the ecosystem without being able to parse its
 * deps would make the CVE check silently read as "scanned, clean" when it
 * actually resolved zero dependencies.
 *
 * Root-only for npm/pip, root-or-one-level-down for maven — reproduces the
 * previous readdir/stat-based bounded detection via pattern shape instead
 * of manual directory walking, so it works identically over a real
 * directory, a zip's in-memory file map, or (future) a GitHub tree.
 */
export async function detectEcosystems(reader: RepoReader): Promise<Ecosystem[]> {
  const ecosystems: Ecosystem[] = [];

  const [npmMatch, pipMatch, mavenMatch] = await Promise.all([
    reader.glob(["package.json"]),
    reader.glob(["requirements*.txt"]),
    reader.glob(["pom.xml", "*/pom.xml"]),
  ]);

  if (npmMatch.length > 0) ecosystems.push("npm");
  if (pipMatch.length > 0) ecosystems.push("pip");
  if (mavenMatch.length > 0) ecosystems.push("maven");

  return ecosystems;
}
