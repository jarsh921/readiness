import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { globby } from "globby";
import { XMLParser } from "fast-xml-parser";

interface RawDependency {
  groupId?: string;
  artifactId?: string;
  version?: string;
}

export interface MavenParseResult {
  /** "groupId:artifactId" -> resolved version, only for deps with a literal resolvable version */
  dependencies: Map<string, string>;
  /** unique coordinates seen vs. how many resolved to a literal version */
  coverage: { resolved: number; total: number };
  /**
   * ALL "groupId:artifactId" coordinates seen, resolved or not — for
   * presence checks like "is this a Spring project" where a version-managed
   * dependency (e.g. spring-boot-starter-web with no explicit <version>,
   * the common BOM-managed case) still needs to count even though it never
   * makes it into `dependencies`.
   */
  allCoordinates: Set<string>;
}

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false });

const PROPERTY_REF = /\$\{([^}]+)\}/;
const MAX_SUBSTITUTION_PASSES = 5;

/**
 * Parses all pom.xml files under rootDir (root + modules), resolving
 * ${property} version references LOCAL-FILE-FIRST, falling back to a
 * cross-file merged map only when not declared in the dependency's own
 * POM. A flat global merge is unsafe: a module overriding a property for
 * its own use could otherwise silently substitute another module's value
 * into the wrong dependency.
 *
 * Coverage is inherently partial — dependencyManagement-inherited versions
 * from an external parent POM/BOM aren't visible without acting like a
 * build tool (no Maven/JDK shell-out, by design). Callers should surface
 * `coverage` rather than treat missing entries as "clean."
 */
export async function parseMavenDependencies(rootDir: string): Promise<MavenParseResult> {
  const pomFiles = await globby(["**/pom.xml"], {
    cwd: rootDir,
    gitignore: true,
    ignore: ["**/node_modules/**", "**/.git/**", "**/target/**"],
  });

  // Root-first, deterministic — glob result order isn't a reliable proxy for this.
  pomFiles.sort((a, b) => pathDepth(a) - pathDepth(b));

  const globalProperties: Record<string, string> = {};
  const parsedPoms: Array<{ properties: Record<string, string>; dependencies: RawDependency[] }> = [];

  for (const relPath of pomFiles) {
    const content = await readFile(join(rootDir, relPath), "utf-8").catch(() => undefined);
    if (!content) continue;

    let parsed: unknown;
    try {
      parsed = parser.parse(content);
    } catch {
      continue;
    }

    const project = (parsed as Record<string, unknown> | undefined)?.project as Record<string, unknown> | undefined;
    if (!project) continue;

    const localProperties = extractProperties(project.properties);
    for (const [key, value] of Object.entries(localProperties)) {
      if (!(key in globalProperties)) globalProperties[key] = value; // root-first wins, due to sort above
    }

    const dependencies: RawDependency[] = [];
    walkForDependencies(project, dependencies);
    parsedPoms.push({ properties: localProperties, dependencies });
  }

  // Dedupe by coordinate across all POMs, tracking resolved vs. unresolved.
  const seen = new Map<string, string | undefined>();
  for (const pom of parsedPoms) {
    for (const dep of pom.dependencies) {
      if (!dep.groupId || !dep.artifactId) continue;
      const key = `${dep.groupId}:${dep.artifactId}`;
      if (seen.get(key) !== undefined) continue; // already resolved from an earlier POM, keep it

      const resolvedVersion = dep.version ? resolveVersion(dep.version, pom.properties, globalProperties) : undefined;
      if (resolvedVersion !== undefined || !seen.has(key)) {
        seen.set(key, resolvedVersion);
      }
    }
  }

  const dependencies = new Map<string, string>();
  let resolvedCount = 0;
  for (const [key, version] of seen) {
    if (version !== undefined) {
      dependencies.set(key, version);
      resolvedCount++;
    }
  }

  return { dependencies, coverage: { resolved: resolvedCount, total: seen.size }, allCoordinates: new Set(seen.keys()) };
}

function pathDepth(relPath: string): number {
  return relPath.split(/[/\\]/).length;
}

function extractProperties(node: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (node && typeof node === "object" && !Array.isArray(node)) {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (typeof value === "string") out[key] = value;
    }
  }
  return out;
}

/**
 * Recursively finds every object shaped like a Maven <dependency> (has
 * groupId + artifactId) sitting directly under a "dependency" key —
 * matching by IMMEDIATE parent key (not just shape) is required: the
 * <project> element itself and its <parent> block both also have
 * groupId+artifactId, and would otherwise be misread as dependencies.
 * More robust than pathing precisely into project.dependencies.dependency,
 * since fast-xml-parser's single-vs-array shape varies with sibling count —
 * this still naturally covers <dependencyManagement><dependencies> too,
 * since those entries' immediate key is still "dependency".
 */
function walkForDependencies(node: unknown, out: RawDependency[], parentKey?: string): void {
  if (Array.isArray(node)) {
    for (const item of node) walkForDependencies(item, out, parentKey);
    return;
  }
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (parentKey === "dependency" && typeof obj.groupId === "string" && typeof obj.artifactId === "string") {
      out.push({
        groupId: obj.groupId,
        artifactId: obj.artifactId,
        version: typeof obj.version === "string" ? obj.version : undefined,
      });
    }
    for (const [key, value] of Object.entries(obj)) {
      walkForDependencies(value, out, key);
    }
  }
}

function resolveVersion(value: string, local: Record<string, string>, global: Record<string, string>): string | undefined {
  let current = value;
  for (let pass = 0; pass < MAX_SUBSTITUTION_PASSES; pass++) {
    const match = PROPERTY_REF.exec(current);
    if (!match) return current;

    const propName = match[1];
    if (propName.startsWith("project.")) return undefined; // self-references, not real dependency info

    const resolved = local[propName] ?? global[propName];
    if (resolved === undefined) return undefined;
    current = current.replace(match[0], resolved);
  }
  return PROPERTY_REF.test(current) ? undefined : current;
}
