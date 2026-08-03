import { describe, expect, it } from "vitest";
import type { CheckInput, ScanContext } from "@readiness/core";
import { errorMonitoringCheck } from "./errorMonitoring.js";

function ctx(target: ScanContext["target"]): CheckInput {
  return {
    ctx: {
      target,
      intake: { usage: "public", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: false, source: "default-conservative" },
      passiveSignals: { detectedEcosystems: [] },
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
});
