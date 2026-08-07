import type { ScoredFinding } from "@readiness/core";

/**
 * Simple v1 heuristic normalizing total risk against a worst-case ceiling
 * (every finding at severity 10 / confidence 1 / applicability 1). This is
 * intentionally rough — phase 2 replaces it with an empirically-derived
 * model once there's outcome data to calibrate against. Shared by the CLI
 * and the web UI so both surfaces show the same number for the same scan.
 *
 * `worstCaseFindingsCount` lets a caller freeze the ceiling independently of
 * `findings.length` — needed by the hosted app's "dismiss this finding"
 * feature, which recomputes the score against a shrinking active-findings
 * list. Without a frozen ceiling this formula is non-monotonic: since the
 * ceiling is proportional to the count, removing a *lower*-scoring finding
 * can shrink the ceiling by more than it shrinks the total risk, making the
 * percentage go DOWN after dismissing something — confirmed live (73% ->
 * 70% after dismissing a low-severity informational finding). Passing the
 * original, pre-dismissal count keeps the ceiling fixed, so removing any
 * finding's score from the numerator can only ever raise the percentage.
 * Defaults to `findings.length` — every existing caller (CLI, MCP, the
 * initial hosted scan) is unaffected.
 */
export function computeReadinessScore(findings: ScoredFinding[], worstCaseFindingsCount?: number): number {
  const denominatorCount = worstCaseFindingsCount ?? findings.length;
  if (denominatorCount === 0) return 100;
  const worstCase = denominatorCount * 10;
  const totalScore = findings.reduce((sum, f) => sum + f.score, 0);
  const pct = 100 * (1 - Math.min(1, totalScore / worstCase));
  return Math.round(pct);
}
