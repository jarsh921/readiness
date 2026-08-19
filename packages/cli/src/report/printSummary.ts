import pc from "picocolors";
import type { ScoredFinding, SkippedCheck, UncoveredProject } from "@readiness/core";
import { computeReadinessScore } from "@readiness/scoring";

export function printSummary(
  findings: ScoredFinding[],
  skipped: SkippedCheck[],
  uncoveredProjects: UncoveredProject[] = [],
): void {
  // detectUncoveredProjects only ever surfaces a self-entry for ecosystems
  // outside {npm, pip, maven, dotnet} — those targets are real, checked
  // cases and never reach here.
  const selfUncovered = uncoveredProjects.find((p) => p.isTarget);
  const siblingsNotThisRun = uncoveredProjects.filter((p) => !p.isTarget && p.supported);
  const siblingsUnsupported = uncoveredProjects.filter((p) => !p.isTarget && !p.supported);

  if (selfUncovered) {
    console.log(
      pc.bold(
        pc.red(
          `\n⚠ This looks like a ${selfUncovered.ecosystem} project — no checks exist for that ecosystem yet ` +
            `(supported: Node.js/JS, Python, Java/Maven, Java/Gradle, .NET, Rust). The score below reflects almost no real coverage, not a clean bill of health.`,
        ),
      ),
    );
  }

  const score = computeReadinessScore(findings);
  const scoreColor = score >= 80 ? pc.green : score >= 50 ? pc.yellow : pc.red;

  console.log(`\n${pc.bold("Readiness score:")} ${scoreColor(`${score}%`)}`);

  const byTier = { green: 0, yellow: 0, red: 0 };
  const byDomain: Record<string, number> = {};
  for (const f of findings) {
    byTier[f.remediationTier]++;
    byDomain[f.domain] = (byDomain[f.domain] ?? 0) + 1;
  }

  console.log(
    `${pc.bold("Findings:")} ${findings.length} total — ` +
      `${pc.green(`${byTier.green} auto-fixable`)}, ` +
      `${pc.yellow(`${byTier.yellow} guided`)}, ` +
      `${pc.red(`${byTier.red} need a decision`)}`,
  );

  if (skipped.length > 0) {
    console.log(pc.dim(`\nSkipped ${skipped.length} check(s) (target not provided):`));
    for (const s of skipped) {
      console.log(pc.dim(`  - ${s.title} (${s.reason})`));
    }
  }

  if (siblingsNotThisRun.length > 0) {
    console.log(
      pc.yellow(
        `\n${siblingsNotThisRun.length} other project(s) in this repo were NOT scanned by this run (rerun with --repo pointed at each):`,
      ),
    );
    for (const p of siblingsNotThisRun) {
      console.log(pc.yellow(`  - ${p.path} (${p.ecosystem})`));
    }
  }

  if (siblingsUnsupported.length > 0) {
    console.log(pc.dim(`\n${siblingsUnsupported.length} other project(s) in this repo use an unsupported ecosystem (no checks exist yet):`));
    for (const p of siblingsUnsupported) {
      console.log(pc.dim(`  - ${p.path} (${p.ecosystem})`));
    }
  }
}
