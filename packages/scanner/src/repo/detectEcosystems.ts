import type { Ecosystem, RepoReader } from "@readiness/core";

/**
 * Cheap, bounded existence checks — NOT the deeper glob used for actual
 * dependency parsing. Every signal here has a matching parser that can
 * actually resolve dependencies from it (pythonManifest.ts,
 * mavenManifest.ts, nugetManifest.ts, cargoManifest.ts) — detecting an
 * ecosystem the scanner can't parse would make dependency-cves silently
 * read as "scanned, clean" when it actually resolved zero dependencies.
 *
 * Root-only for npm (an npm-workspace monorepo always has ONE package.json
 * at the true root, so this alone is enough — the real gap for a monorepo
 * is dependency-NAME extraction, handled separately by
 * allDependencyNames.ts aggregating every nested package.json). pip, maven,
 * dotnet, and cargo all search at any depth, matching their actual
 * dependency parsers exactly — those already look recursively, so a
 * shallower check here would gate off checks for dependencies the scan
 * already found and parsed, a real (not cosmetic) false negative for a
 * nested service in a monorepo (e.g. apps/api/requirements.txt,
 * apps/backend/pom.xml, or a Cargo workspace member several levels down).
 * *.csproj and Cargo.toml in particular have no fixed root-level filename
 * the way package.json/pom.xml do — a solution's projects, or a Cargo
 * workspace's member crates, commonly live entirely in subdirectories with
 * nothing at the true root at all.
 */
export async function detectEcosystems(reader: RepoReader): Promise<Ecosystem[]> {
  const ecosystems: Ecosystem[] = [];

  const [npmMatch, pipMatch, pyprojectMatch, mavenMatch, dotnetMatch, cargoMatch, gradleMatch, iosMatch] = await Promise.all([
    reader.glob(["package.json"]),
    reader.glob(["**/requirements*.txt"]),
    // A pyproject.toml-only project (PEP 621, Poetry, uv — no
    // requirements.txt at all) is still a real Python project; missing this
    // meant every pip-gated check silently no-op'd on it. Matches
    // pythonManifest.ts now parsing pyproject.toml/uv.lock/poetry.lock too.
    reader.glob(["**/pyproject.toml"]),
    reader.glob(["**/pom.xml"]),
    reader.glob(["**/*.csproj"]),
    reader.glob(["**/Cargo.toml"]),
    reader.glob(["**/build.gradle.kts", "**/build.gradle"]),
    // Podfile/Package.swift catch a Swift project even with no Xcode
    // project file committed (rare, but some SPM-only libraries have
    // neither an .xcodeproj nor .xcworkspace at all). .xcodeproj/.xcworkspace
    // are directory bundles, not files — matching "**/*.xcodeproj" directly
    // against a files-only glob (every real RepoReader backend is
    // files-only, confirmed against globby's own default) matches nothing
    // at all, since there's no literal file by that name, only a directory.
    // Matching a real file that's always present INSIDE the bundle instead.
    reader.glob(["**/Podfile", "**/Package.swift", "**/*.xcodeproj/project.pbxproj", "**/*.xcworkspace/contents.xcworkspacedata"]),
  ]);

  if (npmMatch.length > 0) ecosystems.push("npm");
  if (pipMatch.length > 0 || pyprojectMatch.length > 0) ecosystems.push("pip");
  if (mavenMatch.length > 0) ecosystems.push("maven");
  if (dotnetMatch.length > 0) ecosystems.push("dotnet");
  if (cargoMatch.length > 0) ecosystems.push("cargo");
  if (gradleMatch.length > 0) ecosystems.push("gradle");
  if (iosMatch.length > 0) ecosystems.push("ios");

  return ecosystems;
}
