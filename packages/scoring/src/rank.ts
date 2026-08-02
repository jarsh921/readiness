import type { Finding, ScoredFinding } from "@readiness/core";
import { score } from "./formula.js";
import { estimateEffort } from "./effort.js";

export interface RankOptions {
  effortModel?: (finding: Finding) => number;
  sort?: "risk" | "severity";
}

/**
 * Default sort is risk-reduction-per-effort, not raw severity: this is what
 * lets a cheap, high-confidence green fix (e.g. missing security headers)
 * outrank a nominally more severe but low-confidence, high-effort red
 * finding (e.g. a heuristic missing-RLS flag) in the punch list.
 */
export function rankByRiskReductionPerEffort(
  findings: Finding[],
  opts: RankOptions = {},
): ScoredFinding[] {
  const effortModel = opts.effortModel ?? estimateEffort;
  const sortMode = opts.sort ?? "risk";

  const scored = findings
    .filter((f) => f.applicability > 0)
    .map((f): ScoredFinding => {
      const s = score(f);
      const effort = effortModel(f);
      return { ...f, score: s, effort, riskReductionPerEffort: s / effort };
    });

  scored.sort((a, b) =>
    sortMode === "severity"
      ? b.severity - a.severity || b.score - a.score
      : b.riskReductionPerEffort - a.riskReductionPerEffort,
  );

  return scored;
}
