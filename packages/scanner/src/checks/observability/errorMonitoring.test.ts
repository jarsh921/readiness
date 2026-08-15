import { describe, expect, it } from "vitest";
import type { CheckInput, Ecosystem, ScanContext } from "@readiness/core";
import { errorMonitoringCheck } from "./errorMonitoring.js";

function ctx(target: ScanContext["target"], detectedEcosystems: Ecosystem[] = []): CheckInput {
  return {
    ctx: {
      target,
      intake: { usage: "public", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: false, source: "default-conservative" },
      passiveSignals: { detectedEcosystems },
      flags: { fix: false, dryRun: true, yes: true, format: "json", sort: "risk" },
    },
  };
}

describe("errorMonitoringCheck", () => {
  it("uses high confidence when hasRepo is true, even with no repoPath (zip/GitHub-sourced scan)", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true }));
    expect(findings[0].confidence).toBe(0.85);
  });

  it("uses high confidence for a local repoPath scan too", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true, repoPath: "/some/repo" }));
    expect(findings[0].confidence).toBe(0.85);
  });

  it("falls back to low confidence when there's no repo at all (URL-only scan)", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: false, url: "https://example.com" }));
    expect(findings[0].confidence).toBe(0.5);
  });

  it("is green/fixAvailable for npm, matching the existing scaffold", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true }, ["npm"]));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
  });

  it("is green/fixAvailable for a pip-only project now that the Python scaffold exists", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true }, ["pip"]));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].remediation.guidance).toContain("sentry-sdk");
  });

  it("is green/fixAvailable for a maven-only project now that the pom.xml scaffold exists", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true }, ["maven"]));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].remediation.guidance).toContain("io.sentry:sentry");
  });

  it("is green/fixAvailable for a dotnet-only project now that the .csproj scaffold exists", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true }, ["dotnet"]));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].remediation.guidance).toContain("Sentry.AspNetCore");
  });

  it("is green/fixAvailable for a cargo-only project now that the Cargo.toml scaffold exists", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true }, ["cargo"]));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].remediation.guidance).toContain("sentry crate");
  });

  it("stays yellow/not-fixable when no supported ecosystem is detected at all", async () => {
    const findings = await errorMonitoringCheck.run(ctx({ hasRepo: true }, []));
    expect(findings[0].remediationTier).toBe("yellow");
    expect(findings[0].remediation.fixAvailable).toBe(false);
  });
});
