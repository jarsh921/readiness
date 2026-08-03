import Table from "cli-table3";
import pc from "picocolors";
import type { ScoredFinding } from "@readiness/core";

const TIER_ICON: Record<ScoredFinding["remediationTier"], string> = {
  green: pc.green("[auto-fix]"),
  yellow: pc.yellow("[guided]"),
  red: pc.red("[decision]"),
};

const DOMAIN_LABEL: Record<ScoredFinding["domain"], string> = {
  security: "Security",
  reliability: "Reliability",
  observability: "Observability",
  functional: "Functional",
  accessibility: "Accessibility",
};

export function printPunchList(findings: ScoredFinding[]): void {
  if (findings.length === 0) {
    console.log(pc.green("No findings — nothing in scope for this scan flagged an issue."));
    return;
  }

  const table = new Table({
    head: ["#", "Tier", "Domain", "Title", "Severity", "Conf.", "Risk/Effort"],
    wordWrap: true,
    colWidths: [4, 12, 14, 46, 10, 7, 12],
  });

  findings.forEach((f, i) => {
    table.push([
      String(i + 1),
      TIER_ICON[f.remediationTier],
      DOMAIN_LABEL[f.domain],
      f.title,
      String(f.severity),
      f.confidence.toFixed(2),
      f.riskReductionPerEffort.toFixed(2),
    ]);
  });

  console.log(table.toString());
}

export function printFindingDetails(findings: ScoredFinding[]): void {
  findings.forEach((f, i) => {
    console.log(`\n${pc.bold(`${i + 1}. ${f.title}`)} ${TIER_ICON[f.remediationTier]}`);
    console.log(`   ${f.detail}`);
    if (f.locator?.file) console.log(pc.dim(`   at ${f.locator.file}${f.locator.line ? `:${f.locator.line}` : ""}`));
    if (f.locator?.url) console.log(pc.dim(`   at ${f.locator.url}`));
    console.log(`   ${pc.cyan("fix:")} ${f.remediation.summary}`);
    if (f.remediation.guidance) console.log(pc.dim(`   ${f.remediation.guidance}`));
  });
}
