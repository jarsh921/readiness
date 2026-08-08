import type { Finding, RepoHandle } from "@readiness/core";
import type { FixResult } from "./index.js";
import { setChangedFile, type FixedFile } from "./computeFixesForPR.js";
import { LLM_FIXABLE_CHECK_IDS } from "./llmFixAllowlist.js";
import { generateLlmFix } from "./generateLlmFix.js";
import type { LlmFixClient } from "./llmFixClient.js";
import type { LlmFixBudget } from "./llmCost.js";

export interface ComputeLlmFixesForPRResult {
  fixResults: FixResult[];
  changedFiles: FixedFile[];
}

/**
 * LLM counterpart to computeFixesForPR.ts, same result shape and same
 * read-via-RepoHandle/collect-{path,newContent} posture — filters findings
 * to LLM_FIXABLE_CHECK_IDS, then calls generateLlmFix once per eligible
 * finding. Kept as a separate function rather than folded into
 * computeFixesForPR itself so the deterministic green-tier path stays
 * completely unaffected by this one.
 *
 * How many findings the caller passes in, and the budget's dollar ceiling,
 * are the route's call (it knows the per-request policy) — this function
 * just processes whatever it's given.
 */
export async function computeLlmFixesForPR(
  findings: Finding[],
  repo: RepoHandle,
  client: LlmFixClient,
  budget: LlmFixBudget,
): Promise<ComputeLlmFixesForPRResult> {
  const eligible = findings.filter((f) => LLM_FIXABLE_CHECK_IDS.has(f.checkId));
  const fixResults: FixResult[] = [];
  const changedFiles: FixedFile[] = [];

  // Sequential, not Promise.all — budget.hasBudget() (checked inside
  // generateLlmFix) must reflect every prior call's spend before the next
  // one starts, or concurrent calls could all start before any of them
  // registers as having pushed past the ceiling.
  for (const finding of eligible) {
    const { fixResult, changedFile } = await generateLlmFix(finding, repo, client, budget, changedFiles);
    fixResults.push(fixResult);
    if (changedFile) setChangedFile(changedFiles, changedFile.path, changedFile.newContent);
  }

  return { fixResults, changedFiles };
}
