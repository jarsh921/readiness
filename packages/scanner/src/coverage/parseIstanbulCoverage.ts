import type { CoverageReport, CoveragePerFile } from "./types.js";

interface SummaryMetric {
  pct: number;
}

interface SummaryEntry {
  lines?: SummaryMetric;
}

/** Istanbul's `json-summary` reporter output — pre-aggregated per-file percentages, keyed by file path (often absolute) plus a "total" key to skip. */
export function parseIstanbulSummary(raw: string, source: string): CoverageReport | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;

  const perFile: CoveragePerFile[] = [];
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (key === "total") continue;
    const entry = value as SummaryEntry | undefined;
    const pct = entry?.lines?.pct;
    if (typeof pct === "number") {
      perFile.push({ rawPath: key, coveredPct: pct });
    }
  }

  return { ecosystem: "npm", source, perFile };
}

interface FinalFileEntry {
  s?: Record<string, number>;
}

/** Istanbul's raw `coverage-final.json` — per-statement hit counts (the "s" map), no pre-aggregated percentage. Used as a fallback when json-summary isn't configured. */
export function parseIstanbulFinal(raw: string, source: string): CoverageReport | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;

  const perFile: CoveragePerFile[] = [];
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const entry = value as FinalFileEntry | undefined;
    const statementHits = entry?.s;
    if (!statementHits || typeof statementHits !== "object") continue;

    const counts = Object.values(statementHits);
    if (counts.length === 0) {
      perFile.push({ rawPath: key, coveredPct: 100 });
      continue;
    }
    const covered = counts.filter((n) => n > 0).length;
    perFile.push({ rawPath: key, coveredPct: (covered / counts.length) * 100 });
  }

  return { ecosystem: "npm", source, perFile };
}
