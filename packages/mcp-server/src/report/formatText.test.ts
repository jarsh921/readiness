import { describe, expect, it } from "vitest";
import type { ScoredFinding, SkippedCheck, UncoveredProject } from "@readiness/core";
import type { FixResult } from "@readiness/scanner";
import { formatScanReport, formatFixResults } from "./formatText.js";

function finding(overrides: Partial<ScoredFinding> = {}): ScoredFinding {
  return {
    id: "security.missing-headers:next.config.js",
    checkId: "security.missing-headers",
    domain: "security",
    title: "Missing security headers",
    detail: "No CSP/HSTS headers configured.",
    severity: 4,
    confidence: 0.8,
    applicability: 1,
    remediationTier: "green",
    remediation: { summary: "Add standard security headers.", fixAvailable: true },
    score: 3.2,
    effort: 1,
    riskReductionPerEffort: 3.2,
    ...overrides,
  };
}

describe("formatScanReport", () => {
  it("includes the readiness score and finding count summary", () => {
    const text = formatScanReport(72, [finding()], [], []);
    expect(text).toContain("Readiness score: 72%");
    expect(text).toContain("Findings: 1 total — 1 auto-fixable, 0 guided, 0 need a decision");
  });

  it("reports each finding with tier, domain, title, and remediation", () => {
    const text = formatScanReport(50, [finding({ title: "Exposed secret" })], [], []);
    expect(text).toContain("[auto-fix] Security — Exposed secret");
    expect(text).toContain("No CSP/HSTS headers configured.");
    expect(text).toContain("fix: Add standard security headers.");
  });

  it("reports a clean scan distinctly from an empty findings list with no context", () => {
    const text = formatScanReport(100, [], [], []);
    expect(text).toContain("No findings — nothing in scope for this scan flagged an issue.");
  });

  it("lists skipped checks with their reason", () => {
    const skipped: SkippedCheck[] = [{ checkId: "security.cors", title: "CORS policy", reason: "skipped — no --live target provided" }];
    const text = formatScanReport(80, [], skipped, []);
    expect(text).toContain("Skipped 1 check(s)");
    expect(text).toContain("CORS policy (skipped — no --live target provided)");
  });

  it("warns loudly when the scanned target itself is an unsupported ecosystem", () => {
    const uncovered: UncoveredProject[] = [{ path: ".", ecosystem: "Go", isTarget: true, supported: false }];
    const text = formatScanReport(20, [], [], uncovered);
    expect(text).toContain("WARNING: this looks like a Go project");
  });

  it("distinguishes not-scanned-this-run siblings from unsupported-ecosystem siblings", () => {
    const uncovered: UncoveredProject[] = [
      { path: "backend", ecosystem: "Python", isTarget: false, supported: true },
      { path: "extension", ecosystem: "Browser extension", isTarget: false, supported: false },
    ];
    const text = formatScanReport(60, [], [], uncovered);
    expect(text).toContain("1 other project(s) in this repo were NOT scanned by this run");
    expect(text).toContain("backend (Python)");
    expect(text).toContain("1 other project(s) in this repo use an unsupported ecosystem");
    expect(text).toContain("extension (Browser extension)");
  });
});

describe("formatFixResults", () => {
  it("reports when there is nothing to fix", () => {
    expect(formatFixResults([], true)).toBe("No auto-fixable findings for this scan.");
  });

  it("labels a dry run as a preview and shows would-write files plus diffs", () => {
    const results: FixResult[] = [
      {
        checkId: "security.missing-headers",
        files: ["next.config.js"],
        applied: false,
        skipped: false,
        diffs: [{ file: "next.config.js", diff: "+ headers: [...]" }],
      },
    ];
    const text = formatFixResults(results, true);
    expect(text).toContain("Fix preview (dry run, nothing written to disk):");
    expect(text).toContain("would write next.config.js");
    expect(text).toContain("+ headers: [...]");
  });

  it("labels a real run as applied and shows wrote files, without diffs", () => {
    const results: FixResult[] = [{ checkId: "security.missing-headers", files: ["next.config.js"], applied: true, skipped: false }];
    const text = formatFixResults(results, false);
    expect(text).toContain("Applied fixes:");
    expect(text).toContain("wrote next.config.js");
  });

  it("reports skipped fixes with their reason", () => {
    const results: FixResult[] = [
      { checkId: "reliability.error-boundary", files: [], applied: false, skipped: true, reason: "no app/ directory found" },
    ];
    const text = formatFixResults(results, true);
    expect(text).toContain("reliability.error-boundary: skipped — no app/ directory found");
  });
});
