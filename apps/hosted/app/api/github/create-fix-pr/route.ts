import { NextResponse, type NextRequest } from "next/server";
import type { ScoredFinding } from "@readiness/core";
import {
  runScan,
  readRepoFromGitHub,
  GitHubRepoFetchError,
  mintInstallationToken,
  computeFixesForPR,
  computeLlmFixesForPR,
  AnthropicLlmFixClient,
  LlmFixBudget,
  LLM_FIXABLE_CHECK_IDS,
  setChangedFile,
  type FixedFile,
  type FixResult,
  createFixPullRequest,
  findOpenFixPullRequest,
  GitHubPullRequestError,
} from "@readiness/scanner";
import { rankByRiskReductionPerEffort } from "@readiness/scoring";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../../lib/githubInstallCookie";
import { SESSION_COOKIE_NAME, getSessionAccount } from "../../../lib/accounts";
import { getEntitlement, recordUsage } from "../../../lib/entitlements";
import { checkRateLimit } from "../../../lib/rateLimit";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";
// A repo fetch + full scan + a handful of GitHub write calls, now
// potentially with several sequential LLM fix-generation calls on top —
// same generous-headroom reasoning as api/agent-test/route.ts's own bump to
// 120 for a sequential-LLM-calls workload.
export const maxDuration = 120;

const LLM_FIX_COST_CEILING_USD = 0.5;
// Capped independently of the cost ceiling — bounds wall-clock time (each
// call is sequential, see computeLlmFixesForPR.ts) as much as spend.
const MAX_LLM_FINDINGS_PER_PR = 8;
// Real inference spend per request, unlike the free deterministic fixes —
// keyed by owner (not IP): the caller already had to hold a valid GitHub App
// installation for that owner to get this far, so owner is the meaningful
// identity to bound here, not the request's IP.
const LLM_FIX_RATE_LIMIT = { limit: 3, windowMs: 60 * 60 * 1000 };

export async function POST(request: NextRequest) {
  let body: { owner?: unknown; repo?: unknown; includeLlmFixes?: unknown };
  try {
    body = await request.json();
  } catch (err) {
    logWarn("api/github/create-fix-pr", "invalid request body", err);
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const owner = typeof body.owner === "string" ? body.owner.trim() : "";
  const repoName = typeof body.repo === "string" ? body.repo.trim() : "";
  if (!owner || !repoName) {
    return NextResponse.json({ error: "Missing owner/repo." }, { status: 400 });
  }
  const llmFixesRequested = body.includeLlmFixes === true;

  const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  if (!installState) {
    return NextResponse.json({ error: "GitHub isn't connected (or the connection expired) — reconnect and try again." }, { status: 400 });
  }

  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  try {
    const { token } = await mintInstallationToken({ appId, privateKey, installationId: installState.installationId });

    // Cheap single API call before doing any real work — if a PR from a
    // prior run is still open, reuse it instead of opening a duplicate (and
    // instead of spending anything on the LLM path below).
    const existing = await findOpenFixPullRequest({ token, owner, repo: repoName });
    if (existing) {
      return NextResponse.json({ opened: false, reused: true, prUrl: existing.prUrl, reason: "A PR with pending auto-fixes is already open." });
    }

    // Re-fetch and re-scan fresh rather than trusting client-supplied
    // findings — this request is self-contained and always reflects the
    // repo's current state, same posture as the MCP server's apply_fixes.
    const { repo } = await readRepoFromGitHub(token, owner, repoName);
    const result = await runScan({ repo, yes: true, fix: false, dryRun: true, format: "json", sort: "risk" });

    const fixableFindings = result.findings.filter((f) => f.remediation.fixAvailable);
    const { changedFiles: deterministicChangedFiles } = await computeFixesForPR(fixableFindings, repo);

    let llmChangedFiles: FixedFile[] = [];
    let llmFixResults: FixResult[] = [];
    let eligibleForLlm: ScoredFinding[] = [];
    let llmFixesIncluded = false;
    let llmFixesSkippedReason: string | undefined;

    let llmAccountId: number | undefined;

    if (llmFixesRequested) {
      const account = await getSessionAccount(request.cookies.get(SESSION_COOKIE_NAME)?.value);
      const entitlement = account ? await getEntitlement(account.id) : undefined;

      if (!process.env.ANTHROPIC_API_KEY) {
        llmFixesSkippedReason = "AI-generated fixes aren't configured on this deployment.";
      } else if (!account || !entitlement) {
        llmFixesSkippedReason = "Reconnect your GitHub account to enable AI-generated fixes.";
      } else if (!checkRateLimit(`llm-fix:${owner.toLowerCase()}`, LLM_FIX_RATE_LIMIT).allowed) {
        llmFixesSkippedReason = "Too many AI-fix requests for this account recently — try again later.";
      } else if (entitlement.remaining.llm_fix <= 0) {
        llmFixesSkippedReason =
          entitlement.tier === "free"
            ? "AI-generated fixes are a paid feature — upgrade to enable them."
            : `You've used all ${entitlement.limits.llm_fix} AI-fix PRs for this billing period.`;
      } else {
        llmAccountId = account.id;
        eligibleForLlm = rankByRiskReductionPerEffort(result.findings, { sort: "risk" })
          .filter((f) => LLM_FIXABLE_CHECK_IDS.has(f.checkId))
          .slice(0, MAX_LLM_FINDINGS_PER_PR);

        if (eligibleForLlm.length === 0) {
          llmFixesSkippedReason = "No AI-fixable findings for this repo right now.";
        } else {
          const budget = new LlmFixBudget(LLM_FIX_COST_CEILING_USD);
          const llmResult = await computeLlmFixesForPR(eligibleForLlm, repo, new AnthropicLlmFixClient(), budget);
          llmFixResults = llmResult.fixResults;
          llmChangedFiles = llmResult.changedFiles;
          llmFixesIncluded = llmChangedFiles.length > 0;
          if (!llmFixesIncluded) {
            llmFixesSkippedReason = "No AI fixes could be safely generated for this repo's findings right now.";
          } else if (llmAccountId !== undefined) {
            // "AI-fix PR" is the billed unit (one usage_events row per PR
            // that ends up including at least one LLM fix), not one row per
            // finding attempted — matches how the feature is framed to
            // users ("15 AI-fix PRs/mo"), even though actual $ cost varies
            // per request.
            await recordUsage(llmAccountId, "llm_fix", budget.totalSpent);
          }

          // Per-finding outcome, not just the aggregate — an empty
          // changedFiles result on its own doesn't say whether the model
          // declined every finding and why, or something else went wrong.
          // logWarn (not logError) since a finding being skipped is an
          // expected, non-fatal outcome — declining is by design.
          for (let i = 0; i < eligibleForLlm.length; i++) {
            const finding = eligibleForLlm[i];
            const fixResult = llmFixResults[i];
            logWarn(
              "api/github/create-fix-pr",
              `llm fix ${fixResult.applied ? "applied" : "skipped"} for ${finding.checkId} at ${finding.locator?.file ?? "(no locator)"}`,
              fixResult.applied ? undefined : fixResult.reason,
            );
          }
          logWarn("api/github/create-fix-pr", `llm fix budget spent this request`, `$${budget.totalSpent.toFixed(4)}`);
        }
      }
    }

    // Merge onto the deterministic set by path rather than concatenating —
    // the two check-id sets are disjoint today (see llmFixAllowlist.ts), but
    // this keeps a future overlap composing instead of one silently
    // clobbering the other, same contract computeFixesForPR.ts already
    // relies on internally.
    const allChangedFiles: FixedFile[] = [...deterministicChangedFiles];
    for (const f of llmChangedFiles) setChangedFile(allChangedFiles, f.path, f.newContent);

    if (allChangedFiles.length === 0) {
      return NextResponse.json({
        opened: false,
        reason: "No auto-fixable findings for this repo right now.",
        llmFixesIncluded,
        ...(llmFixesRequested ? { llmFixesSkippedReason } : {}),
      });
    }

    const checkIds = [...new Set(fixableFindings.map((f) => f.checkId))];
    const llmFixSummaries = eligibleForLlm
      .map((finding, i) => ({ finding, result: llmFixResults[i] }))
      .filter((entry): entry is { finding: ScoredFinding; result: FixResult } => entry.result?.applied === true);

    const { prUrl } = await createFixPullRequest({
      token,
      owner,
      repo: repoName,
      files: allChangedFiles,
      title: `readiness: apply ${allChangedFiles.length} auto-fix${allChangedFiles.length === 1 ? "" : "es"}`,
      body: [
        "Opened automatically by [readiness](https://github.com/apps/stopslop-scanner) after a scan.",
        "",
        `Addresses: ${[...checkIds, ...llmFixSummaries.map(({ finding }) => finding.checkId)].join(", ")}`,
        "",
        `Files changed: ${allChangedFiles.map((f) => `\`${f.path}\``).join(", ")}`,
        ...(llmFixSummaries.length > 0
          ? [
              "",
              "---",
              "",
              `**AI-generated fixes (${llmFixSummaries.length}) — review carefully, these were written by an LLM, not a template:**`,
              ...llmFixSummaries.map(({ finding, result }) => `- \`${result.files.join(", ")}\` — ${finding.remediation.summary}`),
            ]
          : []),
      ].join("\n"),
    });

    return NextResponse.json({
      opened: true,
      prUrl,
      filesChanged: allChangedFiles.map((f) => f.path),
      llmFixesIncluded,
      ...(llmFixesRequested && !llmFixesIncluded ? { llmFixesSkippedReason } : {}),
    });
  } catch (err) {
    if (err instanceof GitHubRepoFetchError || err instanceof GitHubPullRequestError) {
      logWarn("api/github/create-fix-pr", "rejected", err.message);
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    logError("api/github/create-fix-pr", "failed to open fix PR", err);
    const message = err instanceof Error ? err.message : "Couldn't open a fix PR.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
