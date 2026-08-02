import type { Check, CheckInput, Finding } from "@readiness/core";

export const errorMonitoringCheck: Check = {
  id: "observability.no-error-monitoring",
  domain: "observability",
  title: "No error-monitoring integration detected",
  description: "Checks for a Sentry (or equivalent) dependency/script — relies on the passive signals already collected during intake.",
  requires: [],
  async run(input: CheckInput): Promise<Finding[]> {
    if (input.ctx.passiveSignals.hasSentryDep) return [];

    const confidence = input.ctx.target.repoPath ? 0.85 : 0.5;

    return [
      {
        id: "observability.no-error-monitoring:1",
        checkId: "observability.no-error-monitoring",
        domain: "observability",
        title: "No error-monitoring integration detected",
        detail: "No Sentry (or equivalent) dependency or script tag was found. Without this, exceptions thrown in production have nowhere to be logged or alerted on.",
        severity: 3,
        confidence,
        applicability: 1,
        remediationTier: "green",
        remediation: {
          summary: "Add Sentry (or an equivalent error-monitoring service).",
          fixAvailable: true,
          guidance: "Run with --fix --repo <path> to scaffold Sentry config files and add @sentry/nextjs to package.json. You'll still need to run npm install and set a real DSN.",
        },
      },
    ];
  },
};
