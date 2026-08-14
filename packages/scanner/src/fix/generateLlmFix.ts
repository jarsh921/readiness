import type { Finding, RepoHandle } from "@readiness/core";
import type { FixResult } from "./index.js";
import { currentContent, type FixedFile } from "./computeFixesForPR.js";
import type { LlmFixClient } from "./llmFixClient.js";
import type { LlmFixBudget } from "./llmCost.js";
import { LLM_FIXABLE_WITHOUT_FILE_LOCATOR } from "./llmFixAllowlist.js";

// Full-file rewrites need the whole file sent in and the whole file sent
// back — keep this bounded so a single finding can't consume runaway
// tokens/cost, and skip (never truncate) files over the cap: a partial file
// handed to the model would risk it silently dropping the untouched tail
// when it writes the "full" file back out.
const MAX_FILE_CHARS = 12_000;

export interface GenerateLlmFixResult {
  fixResult: FixResult;
  changedFile?: FixedFile;
}

/**
 * LLM counterpart to computeFixesForPR.ts's deterministic compute*Fix
 * functions — same FixResult contract (skipped/applied/reason), but for one
 * finding at a time via a real (or, in tests, mocked) LLM call rather than a
 * pure string transform. Every guardrail here exists because the model's
 * output can't be trusted the way a template's output can: it must be able
 * to decline, its declines still cost money, and it's never allowed to
 * silently no-op into an "applied" result.
 *
 * `changedFiles` is the batch's own in-progress output (computeLlmFixesForPR
 * passes its accumulating array back in on each call) — read through
 * currentContent() rather than repo.readFile() directly, and also passed
 * through to the client's own read_file tool (llmFixClient.ts), so a
 * second finding that happens to touch a file an earlier finding in the
 * same batch already fixed sees that fix, not the stale original —
 * whether it's handed that file's content up front or has to read_file it
 * itself (a locator-less finding).
 */
export async function generateLlmFix(
  finding: Finding,
  repo: RepoHandle,
  client: LlmFixClient,
  budget: LlmFixBudget,
  changedFiles: FixedFile[] = [],
  additionalContext?: string,
): Promise<GenerateLlmFixResult> {
  const checkId = finding.checkId;
  const findingId = finding.id;
  const filePath = finding.locator?.file;

  let fileContent: string | undefined;
  if (filePath) {
    fileContent = await currentContent(repo, changedFiles, filePath);
    if (fileContent === undefined) {
      return { fixResult: { checkId, findingId, files: [filePath], applied: false, skipped: true, reason: `${filePath} not found` } };
    }
    if (fileContent.length > MAX_FILE_CHARS) {
      return { fixResult: { checkId, findingId, files: [filePath], applied: false, skipped: true, reason: `${filePath} is too large for an automatic fix — edit manually` } };
    }
  } else if (!LLM_FIXABLE_WITHOUT_FILE_LOCATOR.has(checkId)) {
    return { fixResult: { checkId, findingId, files: [], applied: false, skipped: true, reason: "no file locator available for an automated fix" } };
  }
  // else: a locator-less finding (live/crawl-based — broken link, form
  // validation, accessibility) — no file to fetch upfront. The model
  // locates the real file itself via read_file/list_files, guided by the
  // finding's URL/selector and (on a retry) a developer's answer, and
  // reports which file it edited in result.filePath below.

  // Checked before spending anything on this finding — a request already at
  // its ceiling shouldn't make one more call just to immediately discard it.
  if (!budget.hasBudget()) {
    return { fixResult: { checkId, findingId, files: filePath ? [filePath] : [], applied: false, skipped: true, reason: "fix budget for this PR reached — remaining findings left for manual review" } };
  }

  const { result, usage } = await client.generateFix({
    findingTitle: finding.title,
    findingDetail: finding.detail,
    findingGuidance: finding.remediation.guidance,
    filePath,
    fileContent,
    locatorUrl: finding.locator?.url,
    locatorSelector: finding.locator?.selector,
    additionalContext,
    repo,
    changedFiles,
    remainingBudgetUsd: budget.remaining(),
  });
  // Recorded regardless of outcome below — a call the model declined, or one
  // that came back unparseable, still spent real input/output tokens. Only
  // attached to a FixResult below when applied is true — see costUsd's own
  // comment on FixResult for why.
  const costUsd = budget.record(usage);

  if (!result) {
    return { fixResult: { checkId, findingId, files: filePath ? [filePath] : [], applied: false, skipped: true, reason: "model declined or returned an unusable response" } };
  }

  if (!result.applicable) {
    return {
      fixResult: {
        checkId,
        findingId,
        files: filePath ? [filePath] : result.filePath ? [result.filePath] : [],
        applied: false,
        skipped: true,
        reason: result.reason ?? "model determined this finding isn't safely fixable",
        declineNeedsHumanInput: true,
      },
    };
  }

  // The file actually being changed: the one we told the model about, or —
  // for a locator-less finding — the one it found and reported back itself.
  const resolvedPath = filePath ?? result.filePath;
  if (!resolvedPath) {
    return { fixResult: { checkId, findingId, files: [], applied: false, skipped: true, reason: "model reported a fix but didn't say which file it edited" } };
  }

  // For a locator-less finding, fileContent wasn't fetched upfront — fetch
  // it now, both to catch the model hallucinating a nonexistent path and to
  // check for a no-op below, the same way the known-file path already does.
  const originalContent = filePath ? fileContent : await currentContent(repo, changedFiles, resolvedPath);
  if (originalContent === undefined) {
    return { fixResult: { checkId, findingId, files: [resolvedPath], applied: false, skipped: true, reason: `model proposed editing ${resolvedPath}, but that file wasn't found in the repo` } };
  }

  // A response claiming applicable:true but with nothing (or a no-op) in
  // newContent is treated as a skip, not a bug to surface loudly — the same
  // "declining is safe" contract as an explicit applicable:false.
  if (!result.newContent || result.newContent === originalContent) {
    return { fixResult: { checkId, findingId, files: [resolvedPath], applied: false, skipped: true, reason: "model reported a fix but returned no usable change" } };
  }

  return {
    fixResult: { checkId, findingId, files: [resolvedPath], applied: true, skipped: false, costUsd },
    changedFile: { path: resolvedPath, newContent: result.newContent },
  };
}
