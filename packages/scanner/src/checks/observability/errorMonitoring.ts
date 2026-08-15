import type { Check, CheckInput, Finding } from "@readiness/core";

export const errorMonitoringCheck: Check = {
  id: "observability.no-error-monitoring",
  domain: "observability",
  title: "No error-monitoring integration detected",
  description: "Checks for a Sentry (or equivalent) dependency/script — relies on the passive signals already collected during intake.",
  requires: [],
  async run(input: CheckInput): Promise<Finding[]> {
    if (input.ctx.passiveSignals.hasSentryDep) return [];

    const confidence = input.ctx.target.hasRepo ? 0.85 : 0.5;
    // The scaffold fix knows how to write npm/Next.js, pip, and Maven
    // Sentry wiring (addSentryScaffold.ts) — don't claim it's available (or
    // green-tier) for anything else.
    const ecosystems = input.ctx.passiveSignals.detectedEcosystems;
    const npmDetected = ecosystems.includes("npm");
    const pipDetected = ecosystems.includes("pip");
    const mavenDetected = ecosystems.includes("maven");
    const dotnetDetected = ecosystems.includes("dotnet");
    const cargoDetected = ecosystems.includes("cargo");
    const hasSupportedEcosystem = npmDetected || pipDetected || mavenDetected || dotnetDetected || cargoDetected;

    const guidanceParts: string[] = [];
    if (npmDetected) guidanceParts.push("scaffold Sentry config files and add @sentry/nextjs to package.json (then run npm install and set a real DSN)");
    if (pipDetected) guidanceParts.push("add sentry-sdk to requirements.txt and a sentry_init.py you call once at startup (then set a real DSN)");
    if (mavenDetected) guidanceParts.push("add the io.sentry:sentry dependency to pom.xml (you'll still need to call Sentry.init() yourself and set a real DSN)");
    if (dotnetDetected) guidanceParts.push("add the Sentry.AspNetCore PackageReference to your web project's .csproj (you'll still need to call UseSentry() in Program.cs yourself and set a real DSN)");
    if (cargoDetected) guidanceParts.push("add the sentry crate to Cargo.toml (you'll still need to call sentry::init() yourself in main() and set a real DSN)");

    return [
      {
        id: "observability.no-error-monitoring:1",
        checkId: "observability.no-error-monitoring",
        domain: "observability",
        title: "No error-monitoring integration detected",
        detail: "No Sentry (or equivalent) dependency or script tag was found. Without this, exceptions thrown in production have nowhere to be logged or alerted on.",
        severity: 6,
        confidence,
        applicability: 1,
        remediationTier: hasSupportedEcosystem ? "green" : "yellow",
        remediation: {
          summary: "Adds Sentry (or an equivalent error-monitoring service).",
          fixAvailable: hasSupportedEcosystem,
          guidance: hasSupportedEcosystem
            ? `Run with --fix --repo <path> to ${guidanceParts.join("; ")}.`
            : "Add the Sentry SDK for your stack and configure a DSN.",
        },
      },
    ];
  },
};
