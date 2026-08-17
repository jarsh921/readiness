import type { Finding } from "@readiness/core";

/**
 * Some things have no code/URL evidence to look at — "is uptime monitoring
 * configured?" is the one example in this slice, so it's synthesized into a
 * Finding directly here rather than living in the checks/ registry. This
 * used to be gated on a self-reported intake answer, but almost nobody
 * filled the questionnaire out, and the automated webhook-triggered rescan
 * never asked at all (it always ran with conservative defaults) — so
 * "always fires" was already the real behavior for recurring scans on a
 * connected repo. Now it always fires everywhere, worded as an honest
 * suggestion rather than a claim about what was confirmed: uptime
 * monitoring genuinely can't be detected from outside an app, so this is
 * dismissible (same generic dismiss mechanism as every other finding) once
 * a real one exists.
 */
export function deriveIntakeFindings(): Finding[] {
  return [
    {
      id: "observability.no-uptime-monitoring:intake",
      checkId: "observability.no-uptime-monitoring",
      domain: "observability",
      title: "No uptime monitoring configured",
      detail:
        "Uptime monitoring can't be detected from outside your app. If you already have one configured (UptimeRobot, Pulsetic, Better Uptime, your host's built-in monitor, etc.), dismiss this finding. If not, a free monitor pointed at your production URL catches an outage before a user does.",
      severity: 6,
      confidence: 0.5,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Set up a free uptime monitor pointed at your production URL.",
        fixAvailable: false,
        guidance:
          "Add a free monitor (e.g. UptimeRobot, Pulsetic, Better Uptime, or your hosting provider's built-in monitor) that pings your production URL every few minutes and alerts you by email/SMS on failure.",
      },
    },
  ];
}
