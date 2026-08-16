#!/usr/bin/env node
import { Command } from "commander";
import { runScanCommand } from "./commands/scan.js";

const program = new Command();

program
  .name("readiness")
  .description("Production readiness diagnostic — scan a repo and/or a live URL, get a prioritized punch list.")
  .option("--repo <path>", "local repo path to scan")
  .option("--url <url>", "deployed URL to scan (point at a production build, not `next dev`)")
  .option("--yes", "no-op — retained for compatibility; the interactive intake questionnaire was removed, scans always use conservative defaults now", false)
  .option("--fix", "apply the safe auto-fixable findings directly to the local repo (requires --repo)", false)
  .option("--dry-run", "with --fix, preview changes as diffs instead of writing files", false)
  .option(
    "--agent-test",
    "have an LLM agent plan and click through a few real user flows on a local build of the repo (requires --repo and ANTHROPIC_API_KEY; never runs against --url)",
    false,
  )
  .option("--format <format>", "output format: table or json", "table")
  .option("--sort <sort>", "punch-list sort: risk (risk-reduction-per-effort) or severity", "risk")
  .option("--details", "print full detail/remediation text for every finding, not just the table", false)
  .action(async (opts) => {
    await runScanCommand({
      repo: opts.repo,
      url: opts.url,
      yes: Boolean(opts.yes),
      fix: Boolean(opts.fix),
      dryRun: Boolean(opts.dryRun),
      agentTest: Boolean(opts.agentTest),
      format: opts.format === "json" ? "json" : "table",
      sort: opts.sort === "severity" ? "severity" : "risk",
      details: Boolean(opts.details),
    });
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
