import type { RepoReader } from "@readiness/core";
import { XMLParser } from "fast-xml-parser";

export interface NugetParseResult {
  /** NuGet package name -> resolved version, only for references with a literal resolvable version */
  dependencies: Map<string, string>;
  /** unique package names seen vs. how many resolved to a literal version */
  coverage: { resolved: number; total: number };
  /** ALL package names seen (Include= values), resolved or not — for presence checks like "is Sentry already referenced" */
  allCoordinates: Set<string>;
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false });

/**
 * Parses every *.csproj under the repo for <PackageReference> elements (both
 * the common self-closing `<PackageReference Include="X" Version="Y" />`
 * form and the less common nested `<PackageReference Include="X"><Version>Y
 * </Version></PackageReference>` form), plus every Directory.Packages.props
 * for <PackageVersion> entries.
 *
 * Central Package Management (CPM, GA since .NET 8 SDK) is common enough in
 * modern repos to handle explicitly, not as an edge case: under CPM, a
 * .csproj's PackageReference omits Version entirely (`<PackageReference
 * Include="X" />`) and the real version lives in a repo-root
 * Directory.Packages.props instead — without reading that file too, every
 * dependency in a CPM repo would silently resolve to nothing, which is a
 * much bigger coverage gap than Maven's parent-POM case this mirrors.
 *
 * Root-first, local-file-version-wins (same reasoning as
 * parseMavenDependencies): a project-local Version attribute always beats
 * the CPM-file fallback for that same package, in case a project
 * intentionally overrides it.
 */
export async function parseNugetDependencies(reader: RepoReader): Promise<NugetParseResult> {
  const [csprojFiles, propsFiles] = await Promise.all([reader.glob(["**/*.csproj"]), reader.glob(["**/Directory.Packages.props"])]);

  // Root-first, deterministic — glob result order isn't a reliable proxy for
  // this (same reasoning as parseMavenDependencies's identical sort).
  csprojFiles.sort((a, b) => pathDepth(a) - pathDepth(b));
  propsFiles.sort((a, b) => pathDepth(a) - pathDepth(b));

  const centralVersions: Record<string, string> = {};
  for (const relPath of propsFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    for (const ref of parseXmlForPackageRefs(content, "PackageVersion")) {
      if (ref.name && ref.version && !(ref.name in centralVersions)) centralVersions[ref.name] = ref.version;
    }
  }

  const seen = new Map<string, string | undefined>();
  for (const relPath of csprojFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    for (const ref of parseXmlForPackageRefs(content, "PackageReference")) {
      if (!ref.name) continue;
      if (seen.get(ref.name) !== undefined) continue; // already resolved from an earlier project, keep it

      const resolvedVersion = ref.version ?? centralVersions[ref.name];
      if (resolvedVersion !== undefined || !seen.has(ref.name)) {
        seen.set(ref.name, resolvedVersion);
      }
    }
  }

  const dependencies = new Map<string, string>();
  let resolvedCount = 0;
  for (const [name, version] of seen) {
    if (version !== undefined) {
      dependencies.set(name, version);
      resolvedCount++;
    }
  }

  return { dependencies, coverage: { resolved: resolvedCount, total: seen.size }, allCoordinates: new Set(seen.keys()) };
}

function pathDepth(relPath: string): number {
  return relPath.split(/[/\\]/).length;
}

interface RawRef {
  name?: string;
  version?: string;
}

/**
 * Shared by both PackageReference (in a .csproj) and PackageVersion (in
 * Directory.Packages.props) — same element shape, an Include= name attribute
 * plus a version either as a Version= attribute or a nested <Version> child.
 */
function parseXmlForPackageRefs(content: string, tagName: "PackageReference" | "PackageVersion"): RawRef[] {
  let parsed: unknown;
  try {
    parsed = parser.parse(content);
  } catch {
    return [];
  }

  const out: RawRef[] = [];
  walk(parsed, tagName, out);
  return out;
}

function walk(node: unknown, tagName: string, out: RawRef[]): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, tagName, out);
    return;
  }
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (tagName in obj) {
      const refs = obj[tagName];
      for (const ref of Array.isArray(refs) ? refs : [refs]) {
        if (ref && typeof ref === "object") {
          const r = ref as Record<string, unknown>;
          const name = typeof r["@_Include"] === "string" ? (r["@_Include"] as string) : undefined;
          const version = typeof r["@_Version"] === "string" ? (r["@_Version"] as string) : typeof r.Version === "string" ? (r.Version as string) : undefined;
          out.push({ name, version });
        }
      }
    }
    for (const value of Object.values(obj)) walk(value, tagName, out);
  }
}
