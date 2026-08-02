import pc from "picocolors";
import type { ScoredFinding, SkippedCheck } from "@readiness/core";

/**
 * Simple v1 heuristic normalizing total risk against a worst-case ceiling
 * (every finding at severity 5 / confidence 1 / applicability 1). This is
 * intentionally rough — phase 2 replaces it with an empirically-derived
 * model once there's outcome data to calibrate against.
 */
export function computeReadinessScore(findings: ScoredFinding[]): number {
  if (findings.length === 0) return 100;
  const worstCase = findings.length * 5;
  const totalScore = findings.reduce((sum, f) => sum + f.score, 0);
  const pct = 100 * (1 - Math.min(1, totalScore / worstCase));
  return Math.round(pct);
}

export function printSummary(findings: ScoredFinding[], skipped: SkippedCheck[]): void {
  const score = computeReadinessScore(findings);
  const scoreColor = score >= 80 ? pc.green : score >= 50 ? pc.yellow : pc.red;

  console.log(`\n${pc.bold("Readiness score:")} ${scoreColor(`${score}%`)}`);

  const byTier = { green: 0, yellow: 0, red: 0 };
  const byDomain: Record<string, number> = {};
  for (const f of findings) {
    byTier[f.remediationTier]++;
    byDomain[f.domain] = (byDomain[f.domain] ?? 0) + 1;
  }

  console.log(
    `${pc.bold("Findings:")} ${findings.length} total — ` +
      `${pc.green(`${byTier.green} auto-fixable`)}, ` +
      `${pc.yellow(`${byTier.yellow} guided`)}, ` +
      `${pc.red(`${byTier.red} need a decision`)}`,
  );

  if (skipped.length > 0) {
    console.log(pc.dim(`\nSkipped ${skipped.length} check(s) (target not provided):`));
    for (const s of skipped) {
      console.log(pc.dim(`  - ${s.title} (${s.reason})`));
    }
  }
}
