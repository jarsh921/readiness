import { describe, expect, it } from "vitest";
import { deriveIntakeFindings } from "./deriveFindings.js";

describe("deriveIntakeFindings", () => {
  it("always emits the no-uptime-monitoring finding, unconditionally", () => {
    const findings = deriveIntakeFindings();
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("observability.no-uptime-monitoring:intake");
    expect(findings[0].checkId).toBe("observability.no-uptime-monitoring");
  });

  it("words it as a suggestion, not a confident claim about what was confirmed", () => {
    const findings = deriveIntakeFindings();
    expect(findings[0].detail).toContain("can't be detected from outside");
    expect(findings[0].detail).toContain("dismiss this finding");
  });

  it("uses a fixed, honest confidence — not a higher one implying a human confirmed it", () => {
    const findings = deriveIntakeFindings();
    expect(findings[0].confidence).toBe(0.5);
  });

  it("has no automated fix and stays yellow", () => {
    const findings = deriveIntakeFindings();
    expect(findings[0].remediationTier).toBe("yellow");
    expect(findings[0].remediation.fixAvailable).toBe(false);
  });
});
