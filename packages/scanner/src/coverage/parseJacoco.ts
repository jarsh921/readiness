import { XMLParser } from "fast-xml-parser";
import type { CoverageReport, CoveragePerFile } from "./types.js";

/**
 * JaCoCo's XML is attribute-heavy (`<counter type="LINE" missed="3" covered="7"/>`),
 * unlike pom.xml's element-based shape — mavenManifest.ts's `ignoreAttributes: true`
 * parser would silently discard everything this parser needs, so this uses its own
 * instance with attributes preserved (default `@_` prefix).
 */
const jacocoParser = new XMLParser({ ignoreAttributes: false });

function toArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

interface JacocoCounter {
  "@_type"?: string;
  "@_missed"?: string;
  "@_covered"?: string;
}

interface JacocoSourcefile {
  "@_name"?: string;
  counter?: JacocoCounter | JacocoCounter[];
}

interface JacocoPackage {
  "@_name"?: string;
  sourcefile?: JacocoSourcefile | JacocoSourcefile[];
}

interface JacocoDocument {
  report?: {
    package?: JacocoPackage | JacocoPackage[];
  };
}

/** Parses a single module's `target/site/jacoco/jacoco.xml`. Caller enumerates modules and merges `perFile` across calls. */
export function parseJacoco(raw: string, source: string): CoverageReport | undefined {
  let parsed: JacocoDocument;
  try {
    parsed = jacocoParser.parse(raw) as JacocoDocument;
  } catch {
    return undefined;
  }

  const packages = toArray(parsed.report?.package);
  if (packages.length === 0) return undefined;

  const perFile: CoveragePerFile[] = [];
  for (const pkg of packages) {
    const pkgName = pkg["@_name"];
    if (!pkgName) continue;

    for (const file of toArray(pkg.sourcefile)) {
      const fileName = file["@_name"];
      if (!fileName) continue;

      const lineCounter = toArray(file.counter).find((c) => c["@_type"] === "LINE");
      if (!lineCounter) continue;

      const missed = Number(lineCounter["@_missed"] ?? 0);
      const covered = Number(lineCounter["@_covered"] ?? 0);
      const total = missed + covered;
      const coveredPct = total === 0 ? 100 : (covered / total) * 100;

      perFile.push({ rawPath: `${pkgName}/${fileName}`, coveredPct });
    }
  }

  return perFile.length > 0 ? { ecosystem: "maven", source, perFile } : undefined;
}
