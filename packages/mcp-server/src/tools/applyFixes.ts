import { z } from "zod";
import { runScan, applyFixes as applyFixesToRepo } from "@readiness/scanner";
import { formatFixResults } from "../report/formatText.js";
import { errorResult } from "./shared.js";

export const applyFixesInputSchema = z.object({
  repoPath: z.string().describe("Absolute path to the local repo to scan and fix."),
  dryRun: z.boolean().default(true).describe("When true (default), preview changes as diffs instead of writing files. Set false to actually write."),
});

export type ApplyFixesInput = z.infer<typeof applyFixesInputSchema>;

// Mutating when dryRun is false — writes files to disk in repoPath.
export async function applyFixes(input: ApplyFixesInput) {
  try {
    const result = await runScan({
      repoPath: input.repoPath,
      yes: true,
      fix: true,
      dryRun: input.dryRun,
      format: "json",
      sort: "risk",
    });

    const fixResults = await applyFixesToRepo(result.findings, { repoRoot: input.repoPath, dryRun: input.dryRun });
    const text = formatFixResults(fixResults, input.dryRun);

    return { content: [{ type: "text" as const, text }], isError: false };
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : "Fix pass failed.");
  }
}
