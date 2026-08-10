import { NextResponse, type NextRequest } from "next/server";
import type { Finding } from "@readiness/core";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";
import {
  mintInstallationToken,
  readRepoFromGitHub,
  GitHubRepoFetchError,
  runScan,
  postCheckRun,
  postIssueComment,
  addCommitToFixPR,
  generateLlmFix,
  AnthropicLlmFixClient,
  LlmFixBudget,
  githubApiRequest,
  GitHubPullRequestError,
} from "@readiness/scanner";
import { verifyGithubWebhookSignature } from "../../../lib/githubWebhook";
import { getPreviousScan, recordScan, type FindingsSummary, type ScanRecord } from "../../../lib/scans";
import { severityTier, effectiveSeverity } from "../../../lib/severity";
import { getAccount, getAccountByGithubLogin } from "../../../lib/accounts";
import { getEntitlement, recordUsage } from "../../../lib/entitlements";
import { checkRateLimit, LLM_FIX_RATE_LIMIT } from "../../../lib/rateLimit";
import { findPendingQuestionsForPR, resolvePendingQuestion } from "../../../lib/pendingQuestions";
import { LLM_FIX_COST_CEILING_USD, llmFixModel } from "../../../lib/llmFixConfig";
import { computeFixPR } from "../../../lib/computeFixPR";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";
// A repo fetch + full static scan + a Checks API call, plus — for a push
// from a subscribed account — the same potentially-several-sequential-LLM-
// calls attemptAutoFixPR/computeFixPR does. Same generous headroom as
// create-fix-pr's own bump to 120 for that reason.
export const maxDuration = 120;

interface WebhookRepository {
  name: string;
  default_branch: string;
  owner: { login: string };
}

interface PullRequestEventPayload {
  action: string;
  repository: WebhookRepository;
  pull_request: { head: { sha: string } };
  installation?: { id: number };
}

interface PushEventPayload {
  ref: string;
  after: string;
  repository: WebhookRepository;
  installation?: { id: number };
}

interface IssueCommentEventPayload {
  action: string;
  issue: { number: number; pull_request?: unknown };
  comment: { id: number; body: string; user: { login: string; type?: string } };
  repository: WebhookRepository;
  installation?: { id: number };
}

const SCANNED_PULL_REQUEST_ACTIONS = new Set(["opened", "synchronize", "reopened"]);
const QUESTION_MARKER_PATTERN = /<!-- readiness-question:([\w-]+) -->/;

function buildFindingsSummary(findings: Finding[]): FindingsSummary {
  const counts = { red: 0, yellow: 0, green: 0 };
  for (const f of findings) counts[severityTier(effectiveSeverity(f))]++;

  const topFindings = [...findings]
    .sort((a, b) => effectiveSeverity(b) - effectiveSeverity(a))
    .slice(0, 5)
    .map((f) => ({ title: f.title, domain: f.domain, severity: f.severity }));

  return { counts, total: findings.length, topFindings };
}

function buildCheckRunOutput(
  readinessScore: number,
  summary: FindingsSummary,
  previous: ScanRecord | undefined,
): { title: string; summary: string; text: string } {
  const title = `Readiness: ${readinessScore}%`;

  const deltaText = previous
    ? (() => {
        const scoreDelta = readinessScore - previous.readinessScore;
        const countDelta = summary.total - previous.findingsSummary.total;
        return `${scoreDelta >= 0 ? "+" : ""}${scoreDelta} since last scan (${countDelta >= 0 ? "+" : ""}${countDelta} findings).`;
      })()
    : "First scan for this repo.";

  const summaryLine = `${readinessScore}% ready — ${summary.counts.red} critical, ${summary.counts.yellow} moderate, ${summary.counts.green} low. ${deltaText}`;

  const text = [
    `**${summary.total} findings** — ${summary.counts.red} critical, ${summary.counts.yellow} moderate, ${summary.counts.green} low.`,
    "",
    summary.topFindings.length > 0 ? "Top findings:" : "No findings — clean scan.",
    ...summary.topFindings.map((f) => `- **${f.title}** (${f.domain}, severity ${f.severity})`),
  ].join("\n");

  return { title, summary: summaryLine, text };
}

/** Strips our own hidden marker and any quoted-reply blockquote lines (GitHub's "Quote reply" prefixes the quoted comment with `>`) so the model sees only the developer's actual answer, not its own prior question echoed back. */
function extractReplyText(commentBody: string): string {
  return commentBody
    .replace(QUESTION_MARKER_PATTERN, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .trim();
}

/**
 * A human reply to one of our AI-fix question comments (see
 * lib/postLlmFixQuestions.ts) — matched to the specific pending question via
 * a hidden marker (GitHub's "Quote reply" preserves it invisibly), falling
 * back to the oldest still-open question on the PR if the reply doesn't
 * quote one. Retries that one finding with the reply as additional context,
 * and pushes a follow-up commit onto the same PR on success.
 */
async function handleIssueCommentEvent(payload: IssueCommentEventPayload, appId: string, privateKey: string): Promise<NextResponse> {
  if (payload.action !== "created") {
    return NextResponse.json({ ok: true, skipped: `issue_comment action "${payload.action}" not handled` });
  }
  if (!payload.issue.pull_request) {
    return NextResponse.json({ ok: true, skipped: "comment is on an issue, not a PR" });
  }
  if (payload.comment.user.type === "Bot" || payload.comment.user.login.endsWith("[bot]")) {
    return NextResponse.json({ ok: true, skipped: "comment authored by a bot" });
  }

  const owner = payload.repository.owner.login;
  const repoName = payload.repository.name;
  const prNumber = payload.issue.number;

  // Cheap early exit before any DB write beyond this read — covers the
  // overwhelming majority of PR comments, which have nothing to do with
  // this feature.
  const pending = await findPendingQuestionsForPR(owner, repoName, prNumber);
  if (pending.length === 0) {
    return NextResponse.json({ ok: true, skipped: "no pending AI-fix questions on this PR" });
  }

  const markerMatch = payload.comment.body.match(QUESTION_MARKER_PATTERN);
  const matched = (markerMatch && pending.find((q) => q.marker === markerMatch[1])) ?? pending[0];

  // Authorization: this app is scoped to personal-account installations, so
  // requiring the commenter to be the same GitHub login that requested the
  // original PR is the correct v1 check — no collaborator-permission lookup
  // needed.
  const account = await getAccount(matched.accountId);
  if (!account || account.githubLogin.toLowerCase() !== payload.comment.user.login.toLowerCase()) {
    logWarn("api/github/webhook", "issue_comment reply from an unauthorized commenter, ignoring", {
      owner,
      repoName,
      prNumber,
      commenter: payload.comment.user.login,
    });
    return NextResponse.json({ ok: true, skipped: "commenter isn't the account that opened this PR" });
  }

  const installationId = payload.installation?.id;
  if (!installationId) {
    logWarn("api/github/webhook", "issue_comment event carried no installation id, skipping", { owner, repoName });
    return NextResponse.json({ ok: true, skipped: "no installation id on event" });
  }

  const replyText = extractReplyText(payload.comment.body);
  if (!replyText) {
    return NextResponse.json({ ok: true, skipped: "reply had no text after stripping quote/marker" });
  }

  try {
    const { token } = await mintInstallationToken({ appId, privateKey, installationId });

    // Same shared bucket the manual "Open PR" flow uses (lib/rateLimit.ts) —
    // a reply-triggered retry spends exactly like an interactive one.
    if (!checkRateLimit(`llm-fix:${owner.toLowerCase()}`, LLM_FIX_RATE_LIMIT).allowed) {
      await postIssueComment({ token, owner, repo: repoName, prNumber, body: "Too many AI-fix requests for this account recently — try again in a bit." });
      return NextResponse.json({ ok: true, skipped: "rate limited" });
    }

    const entitlement = await getEntitlement(account.id);
    if (entitlement.remaining.llm_fix <= 0) {
      await postIssueComment({
        token,
        owner,
        repo: repoName,
        prNumber,
        body:
          entitlement.tier === "free"
            ? "AI-generated fixes are a paid feature — upgrade to keep going."
            : `You've used all ${entitlement.limits.llm_fix} AI-fix PRs for this billing period — this one will need a manual fix for now.`,
      });
      return NextResponse.json({ ok: true, skipped: "quota exhausted" });
    }

    if (!process.env.ANTHROPIC_API_KEY) {
      return NextResponse.json({ ok: true, skipped: "AI-generated fixes aren't configured on this deployment" });
    }

    // Re-scan fresh at the PR's current head rather than trusting anything
    // stored from when the question was first posted — same "never trust
    // stale data" posture as the rest of this route.
    const pr = await githubApiRequest<{ head: { sha: string } }>(token, `/repos/${owner}/${repoName}/pulls/${prNumber}`);
    const { repo } = await readRepoFromGitHub(token, owner, repoName, pr.head.sha);
    const result = await runScan({ repo, yes: true, fix: false, dryRun: true, format: "json", sort: "risk" });
    const finding = result.findings.find((f) => f.id === matched.findingId);

    if (!finding) {
      await postIssueComment({
        token,
        owner,
        repo: repoName,
        prNumber,
        body: "That finding isn't present in the latest scan anymore — nothing left to fix here.",
      });
      await resolvePendingQuestion(matched.id);
      return NextResponse.json({ ok: true, resolved: "finding no longer present" });
    }

    const budget = new LlmFixBudget(LLM_FIX_COST_CEILING_USD);
    const { fixResult, changedFile } = await generateLlmFix(finding, repo, new AnthropicLlmFixClient(llmFixModel()), budget, [], replyText);

    // v1 is one round of Q&A per finding — a continued decline gets posted
    // as the final word here, not a fresh question.
    if (fixResult.applied && changedFile) {
      await addCommitToFixPR({
        token,
        owner,
        repo: repoName,
        prNumber,
        files: [changedFile],
        commitMessage: `readiness: address follow-up for ${fixResult.checkId}`,
      });
      await recordUsage(account.id, "llm_fix", budget.totalSpent);
      await postIssueComment({ token, owner, repo: repoName, prNumber, body: "Thanks — pushed a fix based on that. 👍" });
    } else {
      await postIssueComment({
        token,
        owner,
        repo: repoName,
        prNumber,
        body: `Still couldn't safely fix this one: ${fixResult.reason ?? "no usable fix from that answer either."}`,
      });
    }
    await resolvePendingQuestion(matched.id);

    return NextResponse.json({ ok: true, applied: fixResult.applied });
  } catch (err) {
    if (err instanceof GitHubRepoFetchError || err instanceof GitHubPullRequestError) {
      logWarn("api/github/webhook", "issue_comment handling rejected", err.message);
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    logError("api/github/webhook", "failed to process issue_comment reply", err);
    const message = err instanceof Error ? err.message : "Webhook processing failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * For subscribed accounts, opens an automatic AI-fix PR after a push to the
 * default branch — the same deterministic+AI-fix bundle the manual "Open PR"
 * button produces (see computeFixPR.ts), just triggered by CI instead of a
 * click. Best-effort and silent: no comment surface exists for a push event
 * (there's no PR yet), so every skip reason (no account signed up for this
 * repo, free tier, rate limited, quota exhausted, nothing fixable) is just a
 * quiet log line, same posture as the free scan this runs alongside.
 *
 * Gated to push events only, not pull_request — computeFixPR always fixes
 * from the default branch's current state (readRepoFromGitHub with no ref),
 * matching the manual button's own scope; fixing a finding live on a PR's
 * own feature branch is a different, unbuilt feature.
 */
async function attemptAutoFixPR(token: string, owner: string, repoName: string): Promise<void> {
  try {
    // account.githubLogin = owner is the stand-in for a real
    // installation-to-account mapping (see accounts.ts) — an app can be
    // installed on a repo whose owner never signed into the web app at all,
    // which is an expected, silent no-op here.
    const account = await getAccountByGithubLogin(owner);
    if (!account) return;

    const entitlement = await getEntitlement(account.id);
    if (entitlement.tier === "free" || entitlement.remaining.llm_fix <= 0) return;

    if (!process.env.ANTHROPIC_API_KEY) return;

    // Same shared bucket every other LLM-fix trigger uses (manual button,
    // reply-triggered retry) — a burst of pushes competes for the same
    // per-account budget rather than getting its own separate allowance.
    if (!checkRateLimit(`llm-fix:${owner.toLowerCase()}`, LLM_FIX_RATE_LIMIT).allowed) {
      logWarn("api/github/webhook", "auto-fix PR skipped: rate limited", { owner, repoName });
      return;
    }

    const result = await computeFixPR({ token, owner, repoName, includeLlmFixes: true, accountId: account.id });
    if (result.opened) {
      logWarn("api/github/webhook", "auto-fix PR opened", { owner, repoName, prUrl: result.prUrl });
    } else if (!result.reused) {
      logWarn("api/github/webhook", "auto-fix PR not opened", { owner, repoName, reason: result.llmFixesSkippedReason });
    }
  } catch (err) {
    // Never lets a fix-PR failure affect the push event's own response —
    // the free scan + check run above has already succeeded by this point.
    logWarn("api/github/webhook", "auto-fix PR attempt failed", err);
  }
}

export async function POST(request: NextRequest) {
  // Raw text, not request.json() — GitHub's signature covers the exact
  // bytes it sent, same reasoning as the Stripe webhook route.
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyGithubWebhookSignature(rawBody, signature, process.env.GITHUB_WEBHOOK_SECRET)) {
    logWarn("api/github/webhook", "signature verification failed");
    return NextResponse.json({ error: "invalid signature" }, { status: 400 });
  }

  const event = request.headers.get("x-github-event");
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch (err) {
    logWarn("api/github/webhook", "invalid JSON body", err);
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  if (event === "issue_comment") {
    return handleIssueCommentEvent(payload as IssueCommentEventPayload, appId, privateKey);
  }

  let owner: string;
  let repoName: string;
  let headSha: string;
  let installationId: number | undefined;
  // Only a push event can trigger the automatic AI-fix PR below —
  // computeFixPR always fixes from the default branch's current state, the
  // same scope the manual "Open PR" button already has.
  let isDefaultBranchPush = false;

  if (event === "pull_request") {
    const body = payload as PullRequestEventPayload;
    if (!SCANNED_PULL_REQUEST_ACTIONS.has(body.action)) {
      return NextResponse.json({ ok: true, skipped: `pull_request action "${body.action}" not scanned` });
    }
    owner = body.repository.owner.login;
    repoName = body.repository.name;
    headSha = body.pull_request.head.sha;
    installationId = body.installation?.id;
  } else if (event === "push") {
    const body = payload as PushEventPayload;
    // Only the default branch — other branches without an open PR aren't
    // being looked at by anyone yet, and every PR is already covered by
    // the pull_request branch above (including pushes that update one).
    if (body.ref !== `refs/heads/${body.repository.default_branch}`) {
      return NextResponse.json({ ok: true, skipped: "push to non-default branch not scanned" });
    }
    owner = body.repository.owner.login;
    repoName = body.repository.name;
    headSha = body.after;
    installationId = body.installation?.id;
    isDefaultBranchPush = true;
  } else {
    return NextResponse.json({ ok: true, skipped: `event "${event}" not handled` });
  }

  if (!installationId) {
    logWarn("api/github/webhook", "event carried no installation id, skipping", { owner, repoName });
    return NextResponse.json({ ok: true, skipped: "no installation id on event" });
  }

  try {
    const { token } = await mintInstallationToken({ appId, privateKey, installationId });
    // Fetched at the exact commit the event fired for, not the branch tip —
    // readRepoFromGitHub already supports a ref/sha argument for this.
    const { repo } = await readRepoFromGitHub(token, owner, repoName, headSha);
    const result = await runScan({ repo, yes: true, fix: false, dryRun: true, format: "json", sort: "risk" });

    const ranked = rankByRiskReductionPerEffort(result.findings, { sort: "risk" });
    const readinessScore = computeReadinessScore(ranked);
    const summary = buildFindingsSummary(result.findings);

    // Read before writing this scan's own row, or the delta would compare
    // against itself.
    const previous = await getPreviousScan(owner, repoName);
    const output = buildCheckRunOutput(readinessScore, summary, previous);

    const { checkRunUrl } = await postCheckRun({ token, owner, repo: repoName, headSha, ...output });
    await recordScan(owner, repoName, headSha, readinessScore, summary);

    // Fire-and-forget from the response's perspective in spirit, but
    // awaited so Vercel doesn't tear down the function before it finishes —
    // attemptAutoFixPR never throws (see its own try/catch), so this can't
    // turn a successful free scan into a failed webhook response.
    if (isDefaultBranchPush) {
      await attemptAutoFixPR(token, owner, repoName);
    }

    return NextResponse.json({ ok: true, checkRunUrl });
  } catch (err) {
    if (err instanceof GitHubRepoFetchError || err instanceof GitHubPullRequestError) {
      logWarn("api/github/webhook", "rejected", err.message);
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    logError("api/github/webhook", "failed to process webhook", err);
    const message = err instanceof Error ? err.message : "Webhook processing failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
