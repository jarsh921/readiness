import { describe, expect, it } from "vitest";
import type { Finding } from "@readiness/core";
import { rankByRiskReductionPerEffort } from "./rank.js";

function finding(overrides: Partial<Finding>): Finding {
  return {
    id: "test:1",
    checkId: "test.check",
    domain: "security",
    title: "test finding",
    detail: "test finding detail",
    severity: 3,
    confidence: 1,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "fix it", fixAvailable: false },
    ...overrides,
  };
}

describe("rankByRiskReductionPerEffort", () => {
  it("ranks a cheap, high-confidence green finding above a nominally more severe, low-confidence red finding", () => {
    const missingHeaders = finding({
      id: "security.missing-headers:1",
      checkId: "security.missing-headers",
      title: "Missing security headers",
      severity: 4,
      confidence: 0.95,
      remediationTier: "green",
    });

    const missingRls = finding({
      id: "security.missing-rls:1",
      checkId: "security.missing-rls",
      title: "Possible missing RLS policy",
      severity: 5,
      confidence: 0.35,
      remediationTier: "red",
    });

    const ranked = rankByRiskReductionPerEffort([missingRls, missingHeaders]);

    expect(ranked[0].checkId).toBe("security.missing-headers");
    expect(ranked[1].checkId).toBe("security.missing-rls");
    expect(ranked[0].riskReductionPerEffort).toBeGreaterThan(ranked[1].riskReductionPerEffort);
  });

  it("filters out findings with zero applicability", () => {
    const notApplicable = finding({ id: "a:1", applicability: 0 });
    const applicable = finding({ id: "b:1", applicability: 1 });

    const ranked = rankByRiskReductionPerEffort([notApplicable, applicable]);

    expect(ranked).toHaveLength(1);
    expect(ranked[0].id).toBe("b:1");
  });

  it("supports raw-severity sort mode", () => {
    const low = finding({ id: "low:1", severity: 2, remediationTier: "green" });
    const high = finding({ id: "high:1", severity: 5, remediationTier: "red" });

    const ranked = rankByRiskReductionPerEffort([low, high], { sort: "severity" });

    expect(ranked[0].id).toBe("high:1");
    expect(ranked[1].id).toBe("low:1");
  });
});
