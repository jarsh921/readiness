import type { Check, CheckInput, CrawlResult, Finding, Severity } from "@readiness/core";

const MAX_FINDINGS = 15;

const IMPACT_TO_SEVERITY: Record<CrawlResult["accessibilityViolations"][number]["impact"], Severity> = {
  critical: 10,
  serious: 8,
  moderate: 6,
  minor: 4,
};

// Axe's impact tiers measure how completely an element is blocked for
// assistive-tech users, not real-world business/security consequence — not
// directly comparable to security's CVSS-anchored severities. Dampens via
// the existing failureLikelihood field (declared everywhere, set nowhere
// else in this codebase) rather than changing `severity` itself, so the
// axe-anchored number stays traceable to what axe actually reported.
const IMPACT_TO_FAILURE_LIKELIHOOD: Record<CrawlResult["accessibilityViolations"][number]["impact"], number> = {
  critical: 0.5, // effective 5.0
  serious: 0.65, // effective 5.2
  moderate: 0.6, // effective 3.6
  minor: 0.7, // effective 2.8
};

interface GroupedViolation {
  ruleId: string;
  impact: CrawlResult["accessibilityViolations"][number]["impact"];
  help: string;
  helpUrl: string;
  pageUrls: string[];
  totalNodeCount: number;
}

export const axeViolationsCheck: Check = {
  id: "accessibility.axe-violations",
  domain: "accessibility",
  title: "Accessibility violations (axe-core)",
  description:
    "Runs axe-core (the standard open-source accessibility rule engine, WCAG2A/AA rules only) against every crawled page. Never auto-fixable — axe identifies exactly which element/rule, but a human still has to write the actual fix.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const violations = input.live.crawlResult.accessibilityViolations;
    if (violations.length === 0) return [];

    const grouped = groupByRule(violations);
    grouped.sort((a, b) => {
      const bySeverity = IMPACT_TO_SEVERITY[b.impact] - IMPACT_TO_SEVERITY[a.impact];
      if (bySeverity !== 0) return bySeverity;
      return b.totalNodeCount - a.totalNodeCount;
    });

    const findings: Finding[] = grouped.slice(0, MAX_FINDINGS).map(toFinding);

    if (grouped.length > MAX_FINDINGS) {
      findings.push(rollupFinding(grouped.length - MAX_FINDINGS));
    }

    return findings;
  },
};

function groupByRule(violations: CrawlResult["accessibilityViolations"]): GroupedViolation[] {
  const byRule = new Map<string, GroupedViolation>();

  for (const v of violations) {
    const existing = byRule.get(v.ruleId);
    if (existing) {
      if (!existing.pageUrls.includes(v.pageUrl)) existing.pageUrls.push(v.pageUrl);
      existing.totalNodeCount += v.nodeCount;
      continue;
    }
    byRule.set(v.ruleId, {
      ruleId: v.ruleId,
      impact: v.impact,
      help: v.help,
      helpUrl: v.helpUrl,
      pageUrls: [v.pageUrl],
      totalNodeCount: v.nodeCount,
    });
  }

  return [...byRule.values()];
}

function toFinding(g: GroupedViolation): Finding {
  const pageCount = g.pageUrls.length;
  const pageNote = pageCount > 1 ? ` across ${pageCount} pages` : "";
  return {
    id: `accessibility.axe-violations:${g.ruleId}`,
    checkId: "accessibility.axe-violations",
    domain: "accessibility",
    title: g.help,
    detail: `axe-core rule "${g.ruleId}" (${g.impact} impact): ${g.totalNodeCount} element(s)${pageNote}. See ${g.helpUrl} for what this rule checks and how to fix it.`,
    severity: IMPACT_TO_SEVERITY[g.impact],
    failureLikelihood: IMPACT_TO_FAILURE_LIKELIHOOD[g.impact],
    confidence: 0.85,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: `Fixes "${g.help}" — see axe-core's own guidance for this rule.`,
      fixAvailable: false,
      guidance: g.helpUrl,
    },
    locator: { url: g.pageUrls[0], urls: pageCount > 1 ? g.pageUrls : undefined },
  };
}

function rollupFinding(count: number): Finding {
  return {
    id: "accessibility.axe-violations:rollup",
    checkId: "accessibility.axe-violations",
    domain: "accessibility",
    title: `${count} more accessibility rule(s) with violations`,
    detail: `Beyond the ${MAX_FINDINGS} individual findings above, ${count} more axe-core rule(s) had at least one violation. Not itemized individually to avoid an undifferentiated list — a full re-scan or a direct axe-core/Lighthouse run will show the complete set.`,
    severity: 4,
    // Mixed bag of whatever impact tiers didn't make the top-15 cut.
    failureLikelihood: 0.6,
    confidence: 0.85,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Review the remaining accessibility rule violations.",
      fixAvailable: false,
    },
  };
}
