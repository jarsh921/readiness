import type { ScoredFinding, SkippedCheck, UncoveredProject } from "@readiness/core";
import type { FixResult } from "@readiness/scanner";

const TIER_LABEL: Record<ScoredFinding["remediationTier"], string> = {
  green: "auto-fix",
  yellow: "guided",
  red: "decision",
};

const DOMAIN_LABEL: Record<ScoredFinding["domain"], string> = {
  security: "Security",
  reliability: "Reliability",
  observability: "Observability",
  functional: "Functional",
  accessibility: "Accessibility",
};

/**
 * Plain text, no ANSI — this is read by an LLM inside an MCP host, not a
 * terminal. Deliberately not a refactor of packages/cli's print functions
 * (those are console.log + picocolors, unusable here since stdio MCP
 * servers must never write to stdout) — a sibling of toJsonReport's
 * "return a string" shape instead, covering the same data.
 */
export function formatScanReport(
  readinessScore: number,
  findings: ScoredFinding[],
  skipped: SkippedCheck[],
  uncoveredProjects: UncoveredProject[] = [],
): string {
  const lines: string[] = [];

  // detectUncoveredProjects only ever surfaces a self-entry for ecosystems
  // outside {npm, pip, maven} — npm/Python/Maven targets are real, checked
  // cases and never reach here.
  const selfUncovered = uncoveredProjects.find((p) => p.isTarget);
  if (selfUncovered) {
    lines.push(
      `WARNING: this looks like a ${selfUncovered.ecosystem} project — no checks exist for that ecosystem yet ` +
        `(supported: Node.js/JS, Python, Java/Maven, Java/Gradle, .NET, Rust). The score below reflects almost no real coverage, not a clean bill of health.`,
      "",
    );
  }

  lines.push(`Readiness score: ${readinessScore}%`);

  const byTier = { green: 0, yellow: 0, red: 0 };
  for (const f of findings) byTier[f.remediationTier]++;
  lines.push(`Findings: ${findings.length} total — ${byTier.green} auto-fixable, ${byTier.yellow} guided, ${byTier.red} need a decision`);
  lines.push("");

  if (findings.length === 0) {
    lines.push("No findings — nothing in scope for this scan flagged an issue.", "");
  } else {
    findings.forEach((f, i) => {
      lines.push(
        `${i + 1}. [${TIER_LABEL[f.remediationTier]}] ${DOMAIN_LABEL[f.domain]} — ${f.title} ` +
          `(severity ${f.severity}, confidence ${f.confidence.toFixed(2)}, risk/effort ${f.riskReductionPerEffort.toFixed(2)})`,
      );
      lines.push(`   ${f.detail}`);
      if (f.locator?.file) lines.push(`   at ${f.locator.file}${f.locator.line ? `:${f.locator.line}` : ""}`);
      if (f.locator?.url) lines.push(`   at ${f.locator.url}`);
      lines.push(`   fix: ${f.remediation.summary}`);
      if (f.remediation.guidance) lines.push(`   ${f.remediation.guidance}`);
      lines.push("");
    });
  }

  if (skipped.length > 0) {
    lines.push(`Skipped ${skipped.length} check(s) (target not provided):`);
    for (const s of skipped) lines.push(`  - ${s.title} (${s.reason})`);
    lines.push("");
  }

  const siblingsNotThisRun = uncoveredProjects.filter((p) => !p.isTarget && p.supported);
  if (siblingsNotThisRun.length > 0) {
    lines.push(
      `${siblingsNotThisRun.length} other project(s) in this repo were NOT scanned by this run ` +
        `(call scan_readiness again with repoPath pointed at each):`,
    );
    for (const p of siblingsNotThisRun) lines.push(`  - ${p.path} (${p.ecosystem})`);
    lines.push("");
  }

  const siblingsUnsupported = uncoveredProjects.filter((p) => !p.isTarget && !p.supported);
  if (siblingsUnsupported.length > 0) {
    lines.push(`${siblingsUnsupported.length} other project(s) in this repo use an unsupported ecosystem (no checks exist yet):`);
    for (const p of siblingsUnsupported) lines.push(`  - ${p.path} (${p.ecosystem})`);
  }

  return lines.join("\n").trim();
}

export function formatFixResults(fixResults: FixResult[], dryRun: boolean): string {
  if (fixResults.length === 0) {
    return "No auto-fixable findings for this scan.";
  }

  const lines: string[] = [dryRun ? "Fix preview (dry run, nothing written to disk):" : "Applied fixes:"];
  for (const r of fixResults) {
    if (r.skipped) {
      lines.push(`  - ${r.checkId}: skipped — ${r.reason}`);
      continue;
    }
    const verb = dryRun ? "would write" : "wrote";
    lines.push(`  - ${r.checkId}: ${verb} ${r.files.join(", ")}`);
    if (dryRun && r.diffs) {
      for (const { diff } of r.diffs) lines.push(diff);
    }
  }
  return lines.join("\n");
}
