import type { RepoReader } from "@readiness/core";

export interface GradleParseResult {
  /** "group:artifact" -> resolved version. Resolved either from a gradle.lockfile entry, an inline "group:artifact:version" literal in a build.gradle(.kts), a Groovy map-style dependency declaration, or a gradle/libs.versions.toml version-catalog reference. */
  dependencies: Map<string, string>;
  /** true when at least one gradle.lockfile was found — Gradle's dependency locking is opt-in (unlike npm/Cargo, where a lockfile is the convention for an application), so this is expected to be false for most real repos. */
  hasLockfile: boolean;
  /**
   * Of the "group:artifact" coordinates DIRECTLY declared in some
   * build.gradle(.kts), how many ended up with a resolved version.
   * Version-catalog references resolve cleanly when the catalog itself
   * pins a literal version (the common case); Kotlin DSL string
   * interpolation (`"$someVersion"`) and Groovy `ext {}` properties are not
   * evaluated and simply won't match, same "best-effort heuristic, not a
   * real interpreter" posture as cargoManifest.ts's Cargo.toml fallback.
   */
  coverage: { resolved: number; total: number };
  /** ALL "group:artifact" coordinates seen across every build.gradle(.kts) plus gradle.lockfile, resolved or not — for presence checks like "is Spring Boot on the classpath" */
  allCoordinates: Set<string>;
}

interface CatalogEntry {
  coordinate: string;
  version?: string;
}

/**
 * Parses Gradle dependency declarations without evaluating Groovy/Kotlin as
 * a real script — both build.gradle and build.gradle.kts are Turing-complete
 * DSLs, so this is necessarily a line/regex-based heuristic scanner, same
 * posture as cargoManifest.ts's hand-rolled TOML walk. Three sources, in
 * precedence order (a later source never overwrites an earlier one, mirroring
 * Cargo.lock-wins-over-Cargo.toml):
 *
 * 1. gradle.lockfile (opt-in, rare in the wild — dependency locking is not
 *    Gradle's default) — a real, fully resolved lock entry.
 * 2. Inline literal / Groovy map-style declarations directly in a
 *    build.gradle(.kts) — an explicit, unambiguous version.
 * 3. gradle/libs.versions.toml version-catalog references (`libs.foo.bar`) —
 *    resolved via the catalog's own [versions]/[libraries] tables. This is
 *    the dominant convention in modern (Gradle 7+) Android/Kotlin projects —
 *    a real repo scanned during development had 100% of its dependencies
 *    declared this way and zero inline literals, so catalog resolution is
 *    the primary path here, not a nice-to-have.
 */
export async function parseGradleDependencies(reader: RepoReader): Promise<GradleParseResult> {
  const dependencies = new Map<string, string>();
  const allCoordinates = new Set<string>();

  const catalog = await parseVersionCatalogs(reader);

  const lockFiles = await reader.glob(["**/gradle.lockfile"]);
  const hasLockfile = lockFiles.length > 0;
  for (const relPath of lockFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    for (const entry of parseGradleLockfile(content)) {
      allCoordinates.add(entry.coordinate);
      if (entry.version !== undefined && !dependencies.has(entry.coordinate)) dependencies.set(entry.coordinate, entry.version);
    }
  }

  const buildFiles = await reader.glob(["**/build.gradle.kts", "**/build.gradle"]);
  buildFiles.sort((a, b) => pathDepth(a) - pathDepth(b)); // root-first, deterministic — same reasoning as parseCargoDependencies/parseMavenDependencies

  const directlyDeclared = new Map<string, string | undefined>();
  for (const relPath of buildFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    for (const ref of parseBuildGradle(content, catalog)) {
      allCoordinates.add(ref.coordinate);
      if (directlyDeclared.has(ref.coordinate)) continue; // already seen from an earlier (root-first) build file
      directlyDeclared.set(ref.coordinate, ref.version);
    }
  }

  for (const [coordinate, version] of directlyDeclared) {
    if (dependencies.has(coordinate)) continue; // gradle.lockfile already resolved this one, it wins
    if (version !== undefined) dependencies.set(coordinate, version);
  }

  const directResolvedCount = [...directlyDeclared.keys()].filter((coordinate) => dependencies.has(coordinate)).length;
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

// gradle.lockfile lines look like: group:artifact:version=configName1,configName2
const LOCKFILE_LINE = /^([^:#=\s]+):([^:#=\s]+):([^=#\s]+)=/;

function parseGradleLockfile(content: string): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  for (const line of content.split("\n")) {
    const match = LOCKFILE_LINE.exec(line.trim());
    if (!match) continue;
    out.push({ coordinate: `${match[1]}:${match[2]}`, version: match[3] });
  }
  return out;
}

/**
 * Gradle's generated type-safe accessors turn a TOML alias's hyphens and
 * underscores into nested dot-separated property access (e.g. the TOML key
 * "desugar_jdk_libs" is referenced in a build file as `libs.desugar.jdk.libs`,
 * and "androidx-lifecycle-process" as `libs.androidx.lifecycle.process`).
 * Rather than reimplementing Gradle's exact camelCase accessor-generation
 * algorithm, both sides are normalized to the same dot-separated form and
 * compared — cheaper and just as correct for matching purposes.
 */
function normalizeAccessor(name: string): string {
  return name.toLowerCase().replace(/[-_.]/g, ".");
}

const TABLE_HEADER = /^\[([A-Za-z]+)\]$/;
const VERSIONS_ENTRY = /^([A-Za-z0-9_.\-]+)\s*=\s*"([^"]*)"/;
const LIBRARY_SHORTHAND = /^([A-Za-z0-9_.\-]+)\s*=\s*"([^:"]+):([^:"]+):([^"]*)"/;

async function parseVersionCatalogs(reader: RepoReader): Promise<Map<string, CatalogEntry>> {
  const catalog = new Map<string, CatalogEntry>();
  const catalogFiles = await reader.glob(["**/gradle/libs.versions.toml", "**/*.versions.toml"]);

  for (const relPath of catalogFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;

    const versions = new Map<string, string>();
    const libraries: Array<{ alias: string; body: string }> = [];
    let section: string | undefined;

    for (const rawLine of content.split("\n")) {
      const line = stripComment(rawLine).trim();
      if (!line) continue;

      const header = TABLE_HEADER.exec(line);
      if (header) {
        section = header[1];
        continue;
      }

      if (section === "versions") {
        const entry = VERSIONS_ENTRY.exec(line);
        if (entry) versions.set(entry[1], entry[2]);
      } else if (section === "libraries") {
        const shorthand = LIBRARY_SHORTHAND.exec(line);
        if (shorthand) {
          catalog.set(normalizeAccessor(shorthand[1]), { coordinate: `${shorthand[2]}:${shorthand[3]}`, version: shorthand[4] || undefined });
          continue;
        }
        const aliasMatch = /^([A-Za-z0-9_.\-]+)\s*=\s*\{(.*)\}\s*$/.exec(line);
        if (aliasMatch) libraries.push({ alias: aliasMatch[1], body: aliasMatch[2] });
      }
    }

    for (const { alias, body } of libraries) {
      const moduleMatch = /\bmodule\s*=\s*"([^:"]+):([^"]+)"/.exec(body);
      const groupMatch = /\bgroup\s*=\s*"([^"]+)"/.exec(body);
      const nameMatch = /\bname\s*=\s*"([^"]+)"/.exec(body);

      let coordinate: string | undefined;
      if (moduleMatch) coordinate = `${moduleMatch[1]}:${moduleMatch[2]}`;
      else if (groupMatch && nameMatch) coordinate = `${groupMatch[1]}:${nameMatch[1]}`;
      if (!coordinate) continue;

      const versionRefMatch = /\bversion\.ref\s*=\s*"([^"]+)"/.exec(body);
      const versionMatch = /\bversion\s*=\s*"([^"]+)"/.exec(body);
      const version = versionRefMatch ? versions.get(versionRefMatch[1]) : versionMatch?.[1];

      catalog.set(normalizeAccessor(alias), { coordinate, version });
    }
  }

  return catalog;
}

interface RawGradleRef {
  coordinate: string;
  /** literal exact version when resolvable (inline literal, Groovy map-style, or a catalog reference that resolved); undefined for an unresolvable reference (still a real dependency, just uncounted in coverage's resolved total) */
  version?: string;
}

// Matches any dependency-configuration call passed a version-catalog
// accessor: implementation(libs.foo.bar), ksp(libs.foo), testImplementation(libs.foo), etc.
// — deliberately not anchored to a fixed list of configuration names, since
// Gradle plugins (KSP, Android's androidTestImplementation/debugImplementation,
// coreLibraryDesugaring, etc.) freely add their own.
const CATALOG_REF = /\b[a-zA-Z][a-zA-Z0-9]*\s*\(\s*libs\.([A-Za-z0-9.]+)\s*\)/g;
// Inline literal coordinate, Kotlin or Groovy quoting: implementation("group:artifact:version")
const INLINE_LITERAL = /["']([A-Za-z0-9_.\-]+):([A-Za-z0-9_.\-]+):([A-Za-z0-9_.\-+\[\](),]+)["']/g;
// Groovy map-style: implementation group: 'g', name: 'a', version: 'v'
const GROOVY_MAP_STYLE = /\bgroup\s*:\s*['"]([^'"]+)['"]\s*,\s*name\s*:\s*['"]([^'"]+)['"]\s*,\s*version\s*:\s*['"]([^'"]+)['"]/g;

function parseBuildGradle(content: string, catalog: Map<string, CatalogEntry>): RawGradleRef[] {
  const out: RawGradleRef[] = [];
  const dependenciesBlock = extractDependenciesBlock(content);
  if (!dependenciesBlock) return out;

  for (const match of dependenciesBlock.matchAll(CATALOG_REF)) {
    const accessor = match[1];
    if (accessor.startsWith("plugins.")) continue; // a Gradle plugin id, not a dependency coordinate
    const resolved = catalog.get(normalizeAccessor(accessor));
    if (resolved) out.push({ coordinate: resolved.coordinate, version: resolved.version });
  }

  for (const match of dependenciesBlock.matchAll(INLINE_LITERAL)) {
    out.push({ coordinate: `${match[1]}:${match[2]}`, version: match[3] });
  }

  for (const match of dependenciesBlock.matchAll(GROOVY_MAP_STYLE)) {
    out.push({ coordinate: `${match[1]}:${match[2]}`, version: match[3] });
  }

  return out;
}

/**
 * Restricts scanning to the dependencies {} block(s) — a bare brace-depth
 * walk, not a real parser, but good enough to avoid matching unrelated
 * colon-separated strings elsewhere in the file (e.g. proguard file lists,
 * namespace/applicationId strings). Handles multiple dependencies {} blocks
 * (uncommon but valid) by concatenating all of them.
 */
function extractDependenciesBlock(content: string): string | undefined {
  const blocks: string[] = [];
  const marker = /\bdependencies\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(content))) {
    const start = match.index + match[0].length;
    let depth = 1;
    let i = start;
    for (; i < content.length && depth > 0; i++) {
      if (content[i] === "{") depth++;
      else if (content[i] === "}") depth--;
    }
    blocks.push(content.slice(start, i - 1));
  }
  return blocks.length > 0 ? blocks.join("\n") : undefined;
}

function stripComment(line: string): string {
  const idx = line.indexOf("#");
  if (idx === -1) return line;
  if (idx === 0 || /\s/.test(line[idx - 1])) return line.slice(0, idx);
  return line;
}
