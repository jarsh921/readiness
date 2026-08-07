import { describe, expect, it } from "vitest";
import type { ScoredFinding } from "@readiness/core";
import { computeReadinessScore } from "./readinessScore.js";

function finding(score: number): ScoredFinding {
  return {
    id: `f-${score}`,
    checkId: "test.check",
    domain: "security",
    title: "test finding",
    detail: "",
    severity: 1,
    confidence: 1,
    applicability: 1,
    remediationTier: "green",
    remediation: { summary: "", fixAvailable: false },
    score,
    effort: 1,
    riskReductionPerEffort: score,
  };
}

describe("computeReadinessScore", () => {
  it("returns 100 for no findings", () => {
    expect(computeReadinessScore([])).toBe(100);
  });

  it("matches the existing single-argument formula (worst case scales with findings.length)", () => {
    // severity 4 * confidence 0.6 = 2.4, worstCase = 1*10 = 10 -> 76%
    expect(computeReadinessScore([finding(2.4)])).toBe(76);
  });

  it("reproduces the real reported bug: dismissing a finding can lower the score when the ceiling isn't frozen", () => {
    const cors = finding(4 * 0.6); // 2.4
    const uptime = finding(6 * 0.5); // 3.0
    expect(computeReadinessScore([cors, uptime])).toBe(73);
    expect(computeReadinessScore([uptime])).toBe(70); // dropped after "dismissing" cors — the bug
  });

  it("freezing the ceiling at the original findings count makes dismissal strictly monotonic", () => {
    const cors = finding(4 * 0.6); // 2.4
    const uptime = finding(6 * 0.5); // 3.0
    const originalCount = 2;

    const both = computeReadinessScore([cors, uptime], originalCount);
    const corsDismissed = computeReadinessScore([uptime], originalCount);
    const uptimeDismissed = computeReadinessScore([cors], originalCount);
    const allDismissed = computeReadinessScore([], originalCount);

    expect(both).toBe(73);
    expect(corsDismissed).toBeGreaterThan(both);
    expect(uptimeDismissed).toBeGreaterThan(both);
    // Dismissing the more severe finding (uptime, score 3.0) should improve
    // the score more than dismissing the less severe one (cors, score 2.4).
    expect(uptimeDismissed).toBeGreaterThan(corsDismissed);
    expect(allDismissed).toBe(100);
  });

  it("returns 100 when the original count was 0, even if passed explicitly", () => {
    expect(computeReadinessScore([], 0)).toBe(100);
  });
});
