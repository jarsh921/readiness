import type { ScoredFinding } from "@readiness/core";

/**
 * Simple v1 heuristic normalizing total risk against a worst-case ceiling
 * (every finding at severity 10 / confidence 1 / applicability 1). This is
 * intentionally rough — phase 2 replaces it with an empirically-derived
 * model once there's outcome data to calibrate against. Shared by the CLI
 * and the web UI so both surfaces show the same number for the same scan.
 */
export function computeReadinessScore(findings: ScoredFinding[]): number {
  if (findings.length === 0) return 100;
  const worstCase = findings.length * 10;
  const totalScore = findings.reduce((sum, f) => sum + f.score, 0);
  const pct = 100 * (1 - Math.min(1, totalScore / worstCase));
  return Math.round(pct);
}
