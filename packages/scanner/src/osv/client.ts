const OSV_QUERYBATCH_URL = "https://api.osv.dev/v1/querybatch";
const OSV_VULN_URL = (id: string) => `https://api.osv.dev/v1/vulns/${id}`;
const BATCH_CHUNK_SIZE = 100;
const MAX_DETAIL_LOOKUPS = 50;

/** OSV.dev's case-sensitive ecosystem identifiers. Maven package names are
 * the composite "groupId:artifactId" string, not separate fields. */
export type OsvEcosystem = "npm" | "PyPI" | "Maven";

export interface OsvVulnerability {
  id: string;
  summary?: string;
  severity: "CRITICAL" | "HIGH" | "MODERATE" | "LOW" | "UNKNOWN";
}

export interface DependencyVulnResult {
  packageName: string;
  version: string;
  vulnerabilities: OsvVulnerability[];
}

/**
 * Queries the public OSV.dev batch API against RESOLVED dependency
 * versions (not package.json ranges). No API key required. On any network
 * failure this returns an empty result set rather than throwing — a
 * temporary OSV outage shouldn't crash the whole scan.
 */
export async function queryOsvForDependencies(
  resolvedVersions: Map<string, string>,
  ecosystem: OsvEcosystem = "npm",
): Promise<DependencyVulnResult[]> {
  const entries = [...resolvedVersions.entries()];
  if (entries.length === 0) return [];

  try {
    const vulnIdsByEntry: string[][] = [];

    for (let i = 0; i < entries.length; i += BATCH_CHUNK_SIZE) {
      const chunk = entries.slice(i, i + BATCH_CHUNK_SIZE);
      const body = {
        queries: chunk.map(([name, version]) => ({
          package: { name, ecosystem },
          version,
        })),
      };

      const response = await fetch(OSV_QUERYBATCH_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        vulnIdsByEntry.push(...chunk.map(() => []));
        continue;
      }

      const json = (await response.json()) as { results?: Array<{ vulns?: Array<{ id: string }> }> };
      const results = json.results ?? [];
      for (let j = 0; j < chunk.length; j++) {
        vulnIdsByEntry.push((results[j]?.vulns ?? []).map((v) => v.id));
      }
    }

    const uniqueIds = [...new Set(vulnIdsByEntry.flat())].slice(0, MAX_DETAIL_LOOKUPS);
    const details = await fetchVulnDetails(uniqueIds);

    const results: DependencyVulnResult[] = [];
    for (let i = 0; i < entries.length; i++) {
      const [packageName, version] = entries[i];
      const ids = vulnIdsByEntry[i] ?? [];
      if (ids.length === 0) continue;
      results.push({
        packageName,
        version,
        vulnerabilities: ids.map((id) => details.get(id) ?? { id, severity: "UNKNOWN" }),
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function fetchVulnDetails(ids: string[]): Promise<Map<string, OsvVulnerability>> {
  const details = new Map<string, OsvVulnerability>();

  await Promise.all(
    ids.map(async (id) => {
      try {
        const response = await fetch(OSV_VULN_URL(id));
        if (!response.ok) {
          details.set(id, { id, severity: "UNKNOWN" });
          return;
        }
        const json = (await response.json()) as {
          summary?: string;
          database_specific?: { severity?: string };
          severity?: Array<{ type: string; score: string }>;
        };
        details.set(id, {
          id,
          summary: json.summary,
          severity: normalizeSeverity(json.database_specific?.severity, json.severity),
        });
      } catch {
        details.set(id, { id, severity: "UNKNOWN" });
      }
    }),
  );

  return details;
}

function normalizeSeverity(
  databaseSpecificSeverity: string | undefined,
  cvss: Array<{ type: string; score: string }> | undefined,
): OsvVulnerability["severity"] {
  const label = databaseSpecificSeverity?.toUpperCase();
  if (label === "CRITICAL" || label === "HIGH" || label === "MODERATE" || label === "LOW") {
    return label;
  }

  const cvssScore = cvss?.[0]?.score;
  const match = cvssScore?.match(/\/[A-Z]{2}:.*$/) ? extractCvssBaseScore(cvssScore) : undefined;
  if (match !== undefined) {
    if (match >= 9) return "CRITICAL";
    if (match >= 7) return "HIGH";
    if (match >= 4) return "MODERATE";
    return "LOW";
  }

  return "UNKNOWN";
}

// CVSS vector strings don't carry the numeric base score directly; without
// pulling in a full CVSS calculator, we can't derive an accurate number, so
// this stays conservative and reports UNKNOWN rather than guessing.
function extractCvssBaseScore(_vector: string): number | undefined {
  return undefined;
}
