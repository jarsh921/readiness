import type { Ecosystem, RepoReader } from "@readiness/core";

/**
 * Cheap, bounded existence checks — NOT the deeper glob used for actual
 * dependency parsing. Python is deliberately requirements*.txt-only (not
 * pyproject.toml): detecting the ecosystem without being able to parse its
 * deps would make the CVE check silently read as "scanned, clean" when it
 * actually resolved zero dependencies.
 *
 * Root-only for npm (an npm-workspace monorepo always has ONE package.json
 * at the true root, so this alone is enough — the real gap for a monorepo
 * is dependency-NAME extraction, handled separately by
 * allDependencyNames.ts aggregating every nested package.json). pip and
 * maven search at any depth, matching the actual dependency parsers
 * (pythonManifest.ts / mavenManifest.ts) exactly — those already look
 * recursively, so a shallower check here would gate off checks for
 * dependencies the scan already found and parsed, a real (not cosmetic)
 * false negative for a nested service in a monorepo (e.g. apps/api/
 * requirements.txt or apps/backend/pom.xml several levels down). dotnet
 * search at any depth too, for the same reason — matching nugetManifest.ts,
 * and because *.csproj has no fixed root-level filename the way
 * package.json/pom.xml do (a solution's projects commonly live entirely in
 * subdirectories with no csproj at the true root at all).
 */
export async function detectEcosystems(reader: RepoReader): Promise<Ecosystem[]> {
  const ecosystems: Ecosystem[] = [];

  const [npmMatch, pipMatch, pyprojectMatch, mavenMatch, dotnetMatch] = await Promise.all([
    reader.glob(["package.json"]),
    reader.glob(["**/requirements*.txt"]),
    // A pyproject.toml-only project (PEP 621, Poetry, uv — no
    // requirements.txt at all) is still a real Python project; missing this
    // meant every pip-gated check silently no-op'd on it. Matches
    // pythonManifest.ts now parsing pyproject.toml/uv.lock/poetry.lock too.
    reader.glob(["**/pyproject.toml"]),
    reader.glob(["**/pom.xml"]),
    reader.glob(["**/*.csproj"]),
  ]);

  if (npmMatch.length > 0) ecosystems.push("npm");
  if (pipMatch.length > 0 || pyprojectMatch.length > 0) ecosystems.push("pip");
  if (mavenMatch.length > 0) ecosystems.push("maven");
  if (dotnetMatch.length > 0) ecosystems.push("dotnet");

  return ecosystems;
}
