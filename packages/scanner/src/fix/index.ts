import type { Finding } from "@readiness/core";
import { applySecurityHeadersFix } from "./addSecurityHeaders.js";
import { applyErrorBoundaryFix } from "./addErrorBoundary.js";
import { applyEnvExampleFix } from "./addEnvExample.js";
import { applySentryScaffoldFix } from "./addSentryScaffold.js";
import { applyCiPipelineFix } from "./addCiPipelineScaffold.js";
import { applyProcessCrashHandlerFix } from "./addProcessCrashHandler.js";
import { applyNotFoundPageFix } from "./addNotFoundPage.js";

export interface FixResult {
  checkId: string;
  files: string[];
  applied: boolean;
  skipped: boolean;
  reason?: string;
  diffs?: Array<{ file: string; diff: string }>;
  /**
   * True only when `reason` is the LLM's own judgment call on this finding
   * (generateLlmFix.ts), as opposed to a structural guardrail skip (no
   * locator, file too large, budget exhausted) or a refusal/unparseable
   * response — those aren't things a human answering a question could
   * unblock, so the PR-comment Q&A flow only posts a question for this case.
   */
  declineNeedsHumanInput?: boolean;
  /**
   * Real $ cost of the LLM call(s) that produced this result — set only
   * when applied is true (a declined/skipped attempt's cost isn't billed
   * against the account's monthly AI-fix quota, even though it was real
   * spend; see computeFixPR.ts's own logWarn for that internal visibility).
   * Lets usage be recorded per-fix rather than only in aggregate per PR.
   */
  costUsd?: number;
  /** The originating Finding's own stable id (`${checkId}:${locatorHash}`) — LLM path only, used to re-locate the same finding on a reply-triggered retry. */
  findingId?: string;
}

export interface ApplyFixesOptions {
  repoRoot: string;
  dryRun: boolean;
}

/**
 * Only ever called against a local --repo target — there's no write target
 * for a URL-only scan. Attempts the small set of truly safe green fixes
 * based on which checkIds (or, for generic-error-page, which specific
 * finding id) are present in the findings; everything else (CORS
 * tightening, CVE bumps, RLS policy content, timeout duration) has no fix
 * function at all and stays yellow/red by design.
 */
export async function applyFixes(findings: Finding[], opts: ApplyFixesOptions): Promise<FixResult[]> {
  const checkIds = new Set(findings.map((f) => f.checkId));
  const results: FixResult[] = [];

  if (checkIds.has("security.missing-headers")) {
    results.push(await applySecurityHeadersFix(opts));
  }
  if (checkIds.has("reliability.missing-error-boundary")) {
    results.push(await applyErrorBoundaryFix(opts));
  }
  if (checkIds.has("security.exposed-secrets")) {
    const secretFindings = findings.filter((f) => f.checkId === "security.exposed-secrets");
    results.push(await applyEnvExampleFix(opts, secretFindings));
  }
  if (checkIds.has("observability.no-error-monitoring")) {
    results.push(await applySentryScaffoldFix(opts));
  }
  if (checkIds.has("reliability.missing-ci-pipeline")) {
    results.push(await applyCiPipelineFix(opts));
  }
  if (checkIds.has("reliability.missing-process-crash-handler")) {
    results.push(await applyProcessCrashHandlerFix(opts));
  }
  // Only the ":next" finding variant is fixable — see the matching comment
  // in computeFixesForPR.ts for why this checks the actual finding id
  // rather than just checkId presence like every case above it.
  if (findings.some((f) => f.id === "functional.generic-error-page:next")) {
    results.push(await applyNotFoundPageFix(opts));
  }

  return results;
}
