import semver from "semver";

const OSV_QUERYBATCH_URL = "https://api.osv.dev/v1/querybatch";
const OSV_VULN_URL = (id: string) => `https://api.osv.dev/v1/vulns/${id}`;
const BATCH_CHUNK_SIZE = 100;
const MAX_DETAIL_LOOKUPS = 50;

/** OSV.dev's case-sensitive ecosystem identifiers. Maven package names are
 * the composite "groupId:artifactId" string, not separate fields. Confirmed
 * live against a known-vulnerable NuGet package (Newtonsoft.Json < 13.0.1,
 * GHSA-5crp-9r3c-p9vr) before adding "NuGet" here — not assumed. Same for
 * "crates.io" (confirmed against `time` < 0.2.23, RUSTSEC-2020-0071 /
 * GHSA-wcg3-cvx6-7396) before adding it. "SwiftURL" is keyed by the
 * package's git source URL with scheme/.git stripped (e.g.
 * "github.com/apple/swift-nio"), NOT a short package name — confirmed
 * live against a known-vulnerable Swift package (apple/swift-nio < 2.42.0,
 * GHSA-7fj7-39wj-c64f) before adding it. There is deliberately no
 * "CocoaPods" entry — confirmed live that OSV.dev has no CocoaPods
 * ecosystem at all (querying it returns "invalid ecosystem"). */
export type OsvEcosystem = "npm" | "PyPI" | "Maven" | "NuGet" | "crates.io" | "SwiftURL";

export interface OsvVulnerability {
  id: string;
  summary?: string;
  severity: "CRITICAL" | "HIGH" | "MODERATE" | "LOW" | "UNKNOWN";
  /**
   * The real version that resolves this specific vulnerability for the
   * installed version, extracted from OSV's own SEMVER range data — set
   * only when confidently known. Exists because a fix (deterministic or
   * LLM) has no other way to know the true patched version: the model has
   * no access to OSV itself, and found live to sometimes state a
   * plausible-sounding but fabricated version number when left to guess
   * (e.g. claiming nanoid was "fixed in 5.0.9" when the real fix was
   * 5.1.16). Undefined whenever it can't be determined with confidence —
   * deliberately never used to assert "no fix exists", only to add
   * information when it's solid.
   */
  fixedVersion?: string;
}

interface OsvRangeEvent {
  introduced?: string;
  fixed?: string;
  last_affected?: string;
  limit?: string;
}

interface OsvRange {
  type: "SEMVER" | "ECOSYSTEM" | "GIT";
  events: OsvRangeEvent[];
}

interface OsvAffected {
  ranges?: OsvRange[];
  versions?: string[];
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
  resolvedVersions: Iterable<[string, string]>,
  ecosystem: OsvEcosystem = "npm",
): Promise<DependencyVulnResult[]> {
  const entries = [...resolvedVersions];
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

      // querybatch trades precision for speed — OSV's own docs note it can
      // return an id whose real affected range doesn't include the exact
      // version queried. Re-check against each vuln's own `affected` data
      // (fetched below anyway for severity) before trusting a batch hit,
      // and carry along the real upgrade target when the range data
      // pins one down — both feed into dependencyCves.ts's finding text.
      const vulnerabilities: OsvVulnerability[] = [];
      for (const id of ids) {
        const detail = details.get(id);
        if (!detail) {
          vulnerabilities.push({ id, severity: "UNKNOWN" });
          continue;
        }
        const check = checkAffected(version, detail.affected);
        if (!check.affected) continue;
        vulnerabilities.push(check.upgradeTo ? { ...detail.vuln, fixedVersion: check.upgradeTo } : detail.vuln);
      }
      if (vulnerabilities.length === 0) continue;

      results.push({ packageName, version, vulnerabilities });
    }
    return results;
  } catch {
    return [];
  }
}

interface VulnDetail {
  vuln: OsvVulnerability;
  affected: OsvAffected[];
}

async function fetchVulnDetails(ids: string[]): Promise<Map<string, VulnDetail>> {
  const details = new Map<string, VulnDetail>();

  await Promise.all(
    ids.map(async (id) => {
      try {
        const response = await fetch(OSV_VULN_URL(id));
        if (!response.ok) {
          details.set(id, { vuln: { id, severity: "UNKNOWN" }, affected: [] });
          return;
        }
        const json = (await response.json()) as {
          summary?: string;
          database_specific?: { severity?: string };
          severity?: Array<{ type: string; score: string }>;
          affected?: OsvAffected[];
        };
        details.set(id, {
          vuln: {
            id,
            summary: json.summary,
            severity: normalizeSeverity(json.database_specific?.severity, json.severity),
          },
          affected: json.affected ?? [],
        });
      } catch {
        details.set(id, { vuln: { id, severity: "UNKNOWN" }, affected: [] });
      }
    }),
  );

  return details;
}

interface AffectedCheck {
  affected: boolean;
  /** The real version to upgrade to that clears the specific window `version` fell into — only ever set alongside `affected: true`, and only when a `fixed` event actually pins one down. */
  upgradeTo?: string;
}

/**
 * Whether `version` genuinely falls within one of `affected`'s ranges or
 * exact-version lists, and — when it does — the real fixed version to
 * upgrade to if the range data pins one down. Fails open (`affected: true`,
 * no `upgradeTo`) whenever the data can't be confidently evaluated — a
 * missed advisory is worse than an extra one a human can dismiss with a
 * "no change needed" — so this only ever narrows an already-loose
 * querybatch hit, never widens it, and never asserts a fixed version it
 * isn't sure of.
 */
function checkAffected(version: string, affected: OsvAffected[]): AffectedCheck {
  if (affected.length === 0) return { affected: true }; // no data to disprove it

  let sawUnparseable = false;

  for (const entry of affected) {
    if (entry.versions?.includes(version)) return { affected: true }; // exact match, no range to derive a target from

    for (const range of entry.ranges ?? []) {
      // ECOSYSTEM ranges use that ecosystem's own version scheme (e.g. PEP
      // 440 for PyPI), which isn't safe to compare with node-semver — skip
      // rather than misjudge. GIT ranges are commit-based, not applicable
      // to a resolved package version at all.
      if (range.type !== "SEMVER") {
        sawUnparseable = true;
        continue;
      }
      const evaluated = evaluateSemverRange(version, range.events);
      if (evaluated === undefined) {
        sawUnparseable = true;
        continue;
      }
      if (evaluated.affected) return evaluated;
    }
  }

  // Every entry had real range/version data and none of it matched — a
  // confident "not affected". Only reachable when nothing above was
  // unparseable; otherwise fail open per the doc comment above.
  return { affected: sawUnparseable };
}

/**
 * OSV's SEMVER range events, in order: `introduced` opens a vulnerable
 * window (inclusive), `fixed` closes it (exclusive — that version and
 * later are safe), `last_affected` closes it inclusively instead. While
 * `version` is inside an open window, remembers that window's own closing
 * `fixed` value as the upgrade target — cleared again once a later event
 * shows `version` isn't actually in that window (already past it, or a
 * later introduced/fixed pair takes over). Returns undefined if any
 * boundary doesn't parse as semver, so the caller can fail open.
 */
function evaluateSemverRange(version: string, events: OsvRangeEvent[]): AffectedCheck | undefined {
  const v = semver.coerce(version);
  if (!v) return undefined;

  let affected = false;
  let upgradeTo: string | undefined;

  for (const event of events) {
    if (event.introduced !== undefined) {
      if (event.introduced === "0") {
        affected = true;
        upgradeTo = undefined;
        continue;
      }
      const introduced = semver.coerce(event.introduced);
      if (!introduced) return undefined;
      if (semver.gte(v, introduced)) {
        affected = true;
        upgradeTo = undefined;
      }
    } else if (event.fixed !== undefined) {
      const fixed = semver.coerce(event.fixed);
      if (!fixed) return undefined;
      // While still short of `fixed`, this is the window `version` is in,
      // and `fixed` is exactly the version that would clear it.
      if (affected && semver.lt(v, fixed)) upgradeTo = event.fixed;
      if (semver.gte(v, fixed)) {
        affected = false;
        upgradeTo = undefined;
      }
    } else if (event.last_affected !== undefined) {
      const lastAffected = semver.coerce(event.last_affected);
      if (!lastAffected) return undefined;
      if (semver.gt(v, lastAffected)) {
        affected = false;
        upgradeTo = undefined;
      }
      // last_affected alone doesn't pin down a specific next-safe version
      // (unlike `fixed`), so it deliberately never sets upgradeTo.
    }
    // `limit` events bound otherwise-unbounded ranges (mostly for GIT
    // ranges) — not meaningful for a SEMVER range's own upper bound here.
  }
  return { affected, upgradeTo: affected ? upgradeTo : undefined };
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
