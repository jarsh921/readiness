import pc from "picocolors";
import { runScan, applyFixes, type FixResult } from "@readiness/scanner";
import { rankByRiskReductionPerEffort } from "@readiness/scoring";
import { printPunchList, printFindingDetails } from "../report/printPunchList.js";
import { printSummary } from "../report/printSummary.js";
import { toJsonReport } from "../report/json.js";

export interface ScanCommandOptions {
  repo?: string;
  url?: string;
  yes: boolean;
  fix: boolean;
  dryRun: boolean;
  format: "table" | "json";
  sort: "risk" | "severity";
  details: boolean;
}

export async function runScanCommand(opts: ScanCommandOptions): Promise<void> {
  if (!opts.repo && !opts.url) {
    console.error(pc.red("Provide at least one of --repo <path> or --url <url>."));
    process.exitCode = 1;
    return;
  }

  const result = await runScan({
    repoPath: opts.repo,
    url: opts.url,
    yes: opts.yes,
    fix: opts.fix,
    dryRun: opts.dryRun,
    format: opts.format,
    sort: opts.sort,
  });

  const ranked = rankByRiskReductionPerEffort(result.findings, { sort: opts.sort });

  if (opts.format === "json") {
    console.log(toJsonReport(ranked, result.skipped, result.uncoveredProjects));
  } else {
    printPunchList(ranked);
    if (opts.details) printFindingDetails(ranked);
    printSummary(ranked, result.skipped, result.uncoveredProjects);
  }

  if (opts.fix) {
    if (!opts.repo) {
      console.log(pc.yellow("\n--fix requires --repo (there's no write target for a URL-only scan) — skipping."));
      return;
    }
    const fixResults = await applyFixes(result.findings, { repoRoot: opts.repo, dryRun: opts.dryRun });
    printFixResults(fixResults, opts.dryRun);
  }
}

function printFixResults(fixResults: FixResult[], dryRun: boolean): void {
  if (fixResults.length === 0) {
    console.log(pc.dim("\nNo auto-fixable findings for this scan."));
    return;
  }

  console.log(`\n${pc.bold(dryRun ? "Fix preview (--dry-run, nothing written):" : "Applied fixes:")}`);
  for (const result of fixResults) {
    if (result.skipped) {
      console.log(pc.dim(`  - ${result.checkId}: skipped — ${result.reason}`));
      continue;
    }
    const verb = dryRun ? "would write" : "wrote";
    console.log(pc.green(`  - ${result.checkId}: ${verb} ${result.files.join(", ")}`));
    if (dryRun && result.diffs) {
      for (const { diff } of result.diffs) {
        console.log(pc.dim(diff));
      }
    }
  }
}
