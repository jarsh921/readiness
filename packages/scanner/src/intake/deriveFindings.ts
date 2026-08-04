import type { Finding, IntakeAnswers } from "@readiness/core";

/**
 * Some checks have no code/URL evidence to look at — they can only be
 * answered by the builder. "Is uptime monitoring configured?" is the one
 * example in this slice: it's an intake question, not a `Check`, so it's
 * synthesized into a Finding directly here rather than living in the
 * checks/ registry.
 */
export function deriveIntakeFindings(intake: IntakeAnswers): Finding[] {
  const findings: Finding[] = [];

  if (intake.uptimeMonitoringConfigured === false || intake.uptimeMonitoringConfigured === "unknown") {
    const confidence = intake.source === "interactive" ? 0.95 : 0.5;
    findings.push({
      id: "observability.no-uptime-monitoring:intake",
      checkId: "observability.no-uptime-monitoring",
      domain: "observability",
      title: "No uptime monitoring configured",
      detail:
        intake.uptimeMonitoringConfigured === "unknown"
          ? "Uptime monitoring status wasn't confirmed (conservative default assumes it's not set up)."
          : "You told the intake that no uptime monitor is configured. Without one, an outage can go unnoticed until a user reports it.",
      severity: 6,
      confidence,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Set up a free uptime monitor pointed at your production URL.",
        fixAvailable: false,
        guidance:
          "Add a free monitor (e.g. UptimeRobot, Better Uptime, or your hosting provider's built-in monitor) that pings your production URL every few minutes and alerts you by email/SMS on failure.",
      },
    });
  }

  return findings;
}
