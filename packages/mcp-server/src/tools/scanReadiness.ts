import { z } from "zod";
import { runScan } from "@readiness/scanner";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";
import { formatScanReport } from "../report/formatText.js";
import { errorResult } from "./shared.js";

export const scanReadinessInputSchema = z.object({
  repoPath: z.string().optional().describe("Absolute path to the local repo to scan."),
  url: z
    .string()
    .optional()
    .describe("Deployed URL to run live, read-only checks against (headers, CORS, exposed secrets, broken links, form validation)."),
  sort: z.enum(["risk", "severity"]).optional().describe("Punch-list sort order. Defaults to risk-reduction-per-effort (\"risk\")."),
});

export type ScanReadinessInput = z.infer<typeof scanReadinessInputSchema>;

// Read-only — never writes to disk and never takes a mutating browser
// action. fix/dryRun stay off/on regardless of caller input; use
// apply_fixes for the mutating path.
export async function scanReadiness(input: ScanReadinessInput) {
  if (!input.repoPath && !input.url) {
    return errorResult("Provide at least one of repoPath or url.");
  }

  try {
    const sort = input.sort ?? "risk";
    const result = await runScan({
      repoPath: input.repoPath,
      url: input.url,
      yes: true,
      fix: false,
      dryRun: true,
      format: "json",
      sort,
    });

    const ranked = rankByRiskReductionPerEffort(result.findings, { sort });
    const readinessScore = computeReadinessScore(ranked);
    const text = formatScanReport(readinessScore, ranked, result.skipped, result.uncoveredProjects);

    return { content: [{ type: "text" as const, text }], isError: false };
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : "Scan failed.");
  }
}
