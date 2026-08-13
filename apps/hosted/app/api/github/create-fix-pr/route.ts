import { NextResponse, type NextRequest } from "next/server";
import { mintInstallationToken, GitHubRepoFetchError, GitHubPullRequestError } from "@readiness/scanner";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../../lib/githubInstallCookie";
import { SESSION_COOKIE_NAME, getSessionAccount } from "../../../lib/accounts";
import { getEntitlement } from "../../../lib/entitlements";
import { checkRateLimit, LLM_FIX_RATE_LIMIT } from "../../../lib/rateLimit";
import { computeFixPR } from "../../../lib/computeFixPR";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";
// A repo fetch + full scan + a handful of GitHub write calls, now
// potentially with several sequential LLM fix-generation calls on top, plus
// (since regenerateLockfile.ts) a real npm subprocess call over the
// network when a fix touches package.json. Found live: 120 wasn't enough
// for a real repo (a React Native app with a large lockfile) with
// AI-generated fixes enabled — it hit Vercel's own hard timeout, which
// returns an HTML error page instead of JSON and broke the client's
// `response.json()` parse. webhook/route.ts's push-triggered path already
// runs this same computeFixPR/regenerateLockfile work at maxDuration=300
// with no issues, so match that here instead of the old 120.
export const maxDuration = 300;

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

    let includeLlmFixes = false;
    let llmAccountId: number | undefined;
    let preCheckSkippedReason: string | undefined;
    // True specifically when the block is "you're on the free tier", as
    // opposed to a config/rate-limit/quota-exhaustion reason — the client
    // uses this to decide whether to show a subscribe CTA vs. plain text.
    let llmFixesUpgradeRequired = false;

    // Looked up regardless of llmFixesRequested — showUpgradeNudge below
    // needs to know the account's tier even when this request never asked
    // for AI fixes at all (e.g. the plain "Open PR" button, not the
    // AI-fixes variant).
    const account = await getSessionAccount(request.cookies.get(SESSION_COOKIE_NAME)?.value);
    const entitlement = account ? await getEntitlement(account.id) : undefined;
    const showUpgradeNudge = !entitlement || entitlement.tier === "free";

    if (llmFixesRequested) {
      if (!process.env.ANTHROPIC_API_KEY) {
        preCheckSkippedReason = "AI-generated fixes aren't configured on this deployment.";
      } else if (!account || !entitlement) {
        preCheckSkippedReason = "Reconnect your GitHub account to enable AI-generated fixes.";
      } else if (!checkRateLimit(`llm-fix:${owner.toLowerCase()}`, LLM_FIX_RATE_LIMIT).allowed) {
        preCheckSkippedReason = "Too many AI-fix requests for this account recently — try again later.";
      } else if (entitlement.remaining.llm_fix <= 0) {
        if (entitlement.tier === "free") {
          preCheckSkippedReason = "AI-generated fixes are a paid feature.";
          llmFixesUpgradeRequired = true;
        } else {
          preCheckSkippedReason = `You've used all ${entitlement.limits.llm_fix} AI-fix PRs for this billing period.`;
        }
      } else {
        includeLlmFixes = true;
        llmAccountId = account.id;
      }
    }

    const result = await computeFixPR({ token, owner, repoName, includeLlmFixes, accountId: llmAccountId, showUpgradeNudge });

    if (result.reused) {
      return NextResponse.json({ opened: false, reused: true, prUrl: result.prUrl, reason: "A PR with pending auto-fixes is already open." });
    }
    if (!result.opened) {
      return NextResponse.json({
        opened: false,
        reason: "No auto-fixable findings for this repo right now.",
        llmFixesIncluded: false,
        ...(llmFixesRequested ? { llmFixesSkippedReason: preCheckSkippedReason ?? result.llmFixesSkippedReason, llmFixesUpgradeRequired } : {}),
      });
    }

    return NextResponse.json({
      opened: true,
      prUrl: result.prUrl,
      filesChanged: result.filesChanged,
      llmFixesIncluded: result.llmFixesIncluded,
      ...(llmFixesRequested && !result.llmFixesIncluded
        ? { llmFixesSkippedReason: preCheckSkippedReason ?? result.llmFixesSkippedReason, llmFixesUpgradeRequired }
        : {}),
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
