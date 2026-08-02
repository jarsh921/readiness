import type { ScoredFinding, SkippedCheck } from "@readiness/core";
import { computeReadinessScore } from "./printSummary.js";

export function toJsonReport(findings: ScoredFinding[], skipped: SkippedCheck[]): string {
  return JSON.stringify(
    {
      readinessScore: computeReadinessScore(findings),
      findings,
      skipped,
    },
    null,
    2,
  );
}
