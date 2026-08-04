export type SeverityTier = "red" | "yellow" | "green";

/** Single source of truth for severity → color bucketing, shared by the punch list and the summary counts above it. */
export function severityTier(severity: number): SeverityTier {
  if (severity >= 4) return "red";
  if (severity === 3) return "yellow";
  return "green";
}
