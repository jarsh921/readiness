import type { ScoredFinding, SkippedCheck, UncoveredProject } from "@readiness/core";
import { computeReadinessScore } from "@readiness/scoring";

export function toJsonReport(
  findings: ScoredFinding[],
  skipped: SkippedCheck[],
  uncoveredProjects: UncoveredProject[],
): string {
  return JSON.stringify(
    {
      readinessScore: computeReadinessScore(findings),
      findings,
      skipped,
      uncoveredProjects,
    },
    null,
    2,
  );
}
