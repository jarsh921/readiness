import type { Finding } from "@readiness/core";

export type SeverityTier = "red" | "yellow" | "green";

/**
 * severity × failureLikelihood — dampens a domain's raw borrowed-authority
 * severity (e.g. axe-core's impact tiers) by how much it actually translates
 * to real-world consequence, without losing the raw traceable number itself.
 */
export function effectiveSeverity(f: Pick<Finding, "severity" | "failureLikelihood">): number {
  return f.severity * (f.failureLikelihood ?? 1);
}

/**
 * Single source of truth for severity → color bucketing, shared by the punch
 * list and the summary counts above it. The yellow/green boundary sits at
 * 2.5, strictly between the integer values 2 and 3, so every domain's
 * untouched integer severity still lands exactly where it did before
 * (5/4→red, 3→yellow, 2/1→green) while a fractional effectiveSeverity from
 * axe's calibration can land cleanly on either side without colliding with
 * an unrelated domain's raw severity.
 */
export function severityTier(severity: number): SeverityTier {
  if (severity >= 4) return "red";
  if (severity >= 2.5) return "yellow";
  return "green";
}
