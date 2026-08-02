import type { Finding } from "@readiness/core";

/**
 * score = severity x confidence x applicability x failureLikelihood
 *
 * failureLikelihood defaults to 1 in phase 1 (no proprietary outcome data yet).
 * Phase 2 replaces the default with an empirically-derived multiplier per check.
 */
export function score(finding: Finding): number {
  const failureLikelihood = finding.failureLikelihood ?? 1;
  return finding.severity * finding.confidence * finding.applicability * failureLikelihood;
}
