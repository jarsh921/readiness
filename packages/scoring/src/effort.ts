import type { Finding, RemediationTier } from "@readiness/core";

const DEFAULT_EFFORT_BY_TIER: Record<RemediationTier, number> = {
  green: 1, // one command / already automated
  yellow: 3, // human reviews a generated diff and applies it
  red: 5, // human must make a real decision, no code touched
};

export function estimateEffort(finding: Finding): number {
  return DEFAULT_EFFORT_BY_TIER[finding.remediationTier];
}
