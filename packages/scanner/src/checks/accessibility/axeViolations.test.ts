import { describe, it, expect } from "vitest";
import type { CheckInput, CrawlResult, LiveHandle } from "@readiness/core";
import { axeViolationsCheck } from "./axeViolations.js";

function fakeLive(accessibilityViolations: CrawlResult["accessibilityViolations"]): LiveHandle {
  return {
    baseUrl: "http://example.com",
    async fetchPage() {
      return { status: 200, headers: new Headers(), body: "" };
    },
    crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations, consoleErrors: [] },
  };
}

function baseInput(live: LiveHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: false },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: [] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    live,
  };
}

describe("axeViolationsCheck", () => {
  it("returns [] when there are no violations", async () => {
    const findings = await axeViolationsCheck.run(baseInput(fakeLive([])));
    expect(findings).toEqual([]);
  });

  it("emits one finding per unique rule, mapping impact to severity", async () => {
    const violations: CrawlResult["accessibilityViolations"] = [
      { pageUrl: "http://example.com/", ruleId: "image-alt", impact: "critical", help: "Images must have alt text", helpUrl: "https://x/image-alt", nodeCount: 2 },
      { pageUrl: "http://example.com/about", ruleId: "color-contrast", impact: "moderate", help: "Elements must meet contrast ratio", helpUrl: "https://x/color-contrast", nodeCount: 1 },
    ];
    const findings = await axeViolationsCheck.run(baseInput(fakeLive(violations)));
    expect(findings).toHaveLength(2);
    const imageAlt = findings.find((f) => f.id === "accessibility.axe-violations:image-alt");
    expect(imageAlt?.severity).toBe(10);
    const contrast = findings.find((f) => f.id === "accessibility.axe-violations:color-contrast");
    expect(contrast?.severity).toBe(6);
  });

  it("dampens severity via failureLikelihood — real-world impact isn't the same as axe's own impact tiers", async () => {
    const violations: CrawlResult["accessibilityViolations"] = [
      { pageUrl: "http://example.com/", ruleId: "image-alt", impact: "critical", help: "Images must have alt text", helpUrl: "https://x/image-alt", nodeCount: 1 },
      { pageUrl: "http://example.com/", ruleId: "label", impact: "serious", help: "Form elements must have labels", helpUrl: "https://x/label", nodeCount: 1 },
      { pageUrl: "http://example.com/", ruleId: "color-contrast", impact: "moderate", help: "Elements must meet contrast ratio", helpUrl: "https://x/color-contrast", nodeCount: 1 },
      { pageUrl: "http://example.com/", ruleId: "region", impact: "minor", help: "Content must be in a landmark", helpUrl: "https://x/region", nodeCount: 1 },
    ];
    const findings = await axeViolationsCheck.run(baseInput(fakeLive(violations)));
    const byId = (id: string) => findings.find((f) => f.id === `accessibility.axe-violations:${id}`);

    expect(byId("image-alt")?.failureLikelihood).toBe(0.5);
    expect(byId("label")?.failureLikelihood).toBe(0.65);
    expect(byId("color-contrast")?.failureLikelihood).toBe(0.6);
    expect(byId("region")?.failureLikelihood).toBe(0.7);

    // Effective severity (severity x failureLikelihood) for even axe's worst
    // tier stays well below a real security-critical finding (severity 10,
    // failureLikelihood defaulting to 1 elsewhere in the codebase).
    const critical = byId("image-alt")!;
    expect(critical.severity * (critical.failureLikelihood ?? 1)).toBeLessThan(6);
  });

  it("aggregates the same rule across multiple pages into one finding", async () => {
    const violations: CrawlResult["accessibilityViolations"] = [
      { pageUrl: "http://example.com/", ruleId: "label", impact: "critical", help: "Form elements must have labels", helpUrl: "https://x/label", nodeCount: 1 },
      { pageUrl: "http://example.com/contact", ruleId: "label", impact: "critical", help: "Form elements must have labels", helpUrl: "https://x/label", nodeCount: 3 },
    ];
    const findings = await axeViolationsCheck.run(baseInput(fakeLive(violations)));
    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toContain("4 element(s) across 2 pages");
  });

  it("lists every distinct page that triggered the same rule in locator.urls", async () => {
    const violations: CrawlResult["accessibilityViolations"] = [
      { pageUrl: "http://example.com/", ruleId: "label", impact: "critical", help: "Form elements must have labels", helpUrl: "https://x/label", nodeCount: 1 },
      { pageUrl: "http://example.com/contact", ruleId: "label", impact: "critical", help: "Form elements must have labels", helpUrl: "https://x/label", nodeCount: 3 },
      { pageUrl: "http://example.com/", ruleId: "label", impact: "critical", help: "Form elements must have labels", helpUrl: "https://x/label", nodeCount: 1 },
    ];
    const findings = await axeViolationsCheck.run(baseInput(fakeLive(violations)));
    expect(findings[0].locator?.url).toBe("http://example.com/");
    expect(findings[0].locator?.urls).toEqual(["http://example.com/", "http://example.com/contact"]);
  });

  it("leaves locator.urls unset when a rule was only seen on one page", async () => {
    const violations: CrawlResult["accessibilityViolations"] = [
      { pageUrl: "http://example.com/", ruleId: "image-alt", impact: "critical", help: "Images must have alt text", helpUrl: "https://x/image-alt", nodeCount: 1 },
    ];
    const findings = await axeViolationsCheck.run(baseInput(fakeLive(violations)));
    expect(findings[0].locator?.urls).toBeUndefined();
  });

  it("caps individual findings at 15 and rolls the rest into one summary finding", async () => {
    const violations: CrawlResult["accessibilityViolations"] = [];
    for (let i = 0; i < 18; i++) {
      violations.push({ pageUrl: "http://example.com/", ruleId: `rule-${i}`, impact: "minor", help: `Rule ${i}`, helpUrl: `https://x/rule-${i}`, nodeCount: 1 });
    }
    const findings = await axeViolationsCheck.run(baseInput(fakeLive(violations)));
    const individual = findings.filter((f) => f.id !== "accessibility.axe-violations:rollup");
    const rollup = findings.find((f) => f.id === "accessibility.axe-violations:rollup");
    expect(individual).toHaveLength(15);
    expect(rollup).toBeDefined();
    expect(rollup!.title).toContain("3 more");
    expect(rollup!.failureLikelihood).toBe(0.6);
  });

  it("never sets fixAvailable: true", async () => {
    const violations: CrawlResult["accessibilityViolations"] = [
      { pageUrl: "http://example.com/", ruleId: "image-alt", impact: "critical", help: "Images must have alt text", helpUrl: "https://x/image-alt", nodeCount: 1 },
    ];
    const findings = await axeViolationsCheck.run(baseInput(fakeLive(violations)));
    expect(findings.every((f) => f.remediation.fixAvailable === false)).toBe(true);
  });
});
