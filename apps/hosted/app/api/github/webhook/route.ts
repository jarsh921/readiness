import { NextResponse, after, type NextRequest } from "next/server";
import type { Finding, RepoHandle } from "@readiness/core";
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
  checkUrlIsSafeToCrawl,
  localLaunchOptions,
  serverlessLaunchOptions,
  type ChromiumLaunch,
} from "@readiness/scanner";
import { verifyGithubWebhookSignature } from "../../../lib/githubWebhook";
import { getPreviousScan, recordScan, type FindingsSummary, type ScanRecord } from "../../../lib/scans";
import { severityTier, effectiveSeverity } from "../../../lib/severity";
import { getAccount, getAccountByGithubLogin, type Account } from "../../../lib/accounts";
import { getEntitlement, recordUsage } from "../../../lib/entitlements";
import { checkRateLimit, LLM_FIX_RATE_LIMIT } from "../../../lib/rateLimit";
import {
  findPendingQuestionsForPR,
  findPendingQuestionByCommentId,
  resolvePendingQuestion,
  dismissPendingQuestion,
  undismissPendingQuestion,
  type PendingQuestion,
} from "../../../lib/pendingQuestions";
import { parseTaggedReplies } from "../../../lib/replyTags";
import { dismissCheckboxTransition } from "../../../lib/dismissCheckbox";
import { getDismissedFindingIds, createDismissal, removeDismissal } from "../../../lib/dismissedFindings";
import { getLiveUrl } from "../../../lib/repoLiveUrls";
import { getFixMode } from "../../../lib/repoFixModes";
import { claimWebhookDelivery } from "../../../lib/webhookDeliveries";
import { llmFixCeilingUsd, llmFixModel } from "../../../lib/llmFixConfig";
import { computeFixPR } from "../../../lib/computeFixPR";
import { computeFindingsIssue } from "../../../lib/computeFindingsIssue";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";
// A repo fetch + full static scan + a Checks API call, plus — for a push
// from a subscribed account — the same potentially-several-sequential-LLM-
// calls attemptAutoFixPR/computeFixPR does. Bumped from 120 to 300 after a
// real ~40MB production repo's auto-fix attempt (re-scan + several
// sequential LLM calls) got cut off by the Vercel function's own timeout
// even though the free scan itself finished in seconds — 300s is Hobby's
// own ceiling under Fluid Compute (on by default for new projects as of
// mid-2026), so this does NOT require Pro — verify current limits at
// https://vercel.com/docs/functions/limitations before assuming otherwise.
export const maxDuration = 300;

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
  /** Who triggered this delivery — for an "edited" action this is whoever made the edit (e.g. checked a checkbox), not comment.user, which stays the original author. */
  sender: { login: string };
  /** Only present on an "edited" action — the comment's body before the edit. */
  changes?: { body?: { from: string } };
}

/** The lighter repo shape GitHub sends on installation/installation_repositories events — no default_branch, unlike WebhookRepository. */
interface InstallationRepoRef {
  name: string;
  full_name: string;
}

interface InstallationEventPayload {
  action: string;
  installation: { id: number };
  /** Only present on action "created" — every repo granted at install time. */
  repositories?: InstallationRepoRef[];
}

interface InstallationRepositoriesEventPayload {
  action: string;
  installation: { id: number };
  /** Only present on action "added". */
  repositories_added?: InstallationRepoRef[];
}

const SCANNED_PULL_REQUEST_ACTIONS = new Set(["opened", "synchronize", "reopened"]);

// A whale account installing on "all repositories" can hand a single
// installation/installation_repositories delivery dozens of repos at once —
// capped so one webhook can't turn into an hours-long background job. The
// rest still get scanned normally on their next push; this only covers the
// "get a result without a throwaway push" convenience for the first batch.
const MAX_REPOS_TO_SCAN_ON_CONNECT = 10;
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
 * A human reply to one or more of our AI-fix question comments (see
 * lib/postLlmFixQuestions.ts). Matched to specific pending question(s) via,
 * in order: a hidden marker if present (rarely — found live that GitHub's
 * "Quote reply" quotes the rendered comment, not its raw source, so the
 * marker essentially never survives it); numbered tags like "2:" parsed by
 * lib/replyTags.ts, which can match several questions in one comment; or,
 * with no number at all, auto-matching the sole open question if there's
 * only one. A reply that's genuinely ambiguous (no number, more than one
 * question open) gets a clarifying reply asking for the number instead of a
 * guess — this function never silently guesses wrong. Retries each matched
 * finding with its answer as additional context, and pushes a follow-up
 * commit onto the same PR for each one that succeeds.
 */
async function handleIssueCommentEvent(payload: IssueCommentEventPayload, appId: string, privateKey: string): Promise<NextResponse> {
  if (payload.action === "edited") {
    return handleIssueCommentEdited(payload, appId, privateKey);
  }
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

  // Every pending question on one PR was posted for the same account (the
  // one whose scan produced this PR) — one check up front covers all of
  // them, regardless of which question(s) end up matched below.
  const account = await getAccount(pending[0].accountId);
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

  const markerMatch = payload.comment.body.match(QUESTION_MARKER_PATTERN);
  const markerMatched = markerMatch && pending.find((q) => q.marker === markerMatch[1]);

  let matches: Array<{ question: PendingQuestion; text: string }>;
  if (markerMatched) {
    matches = [{ question: markerMatched, text: replyText }];
  } else {
    const tagged = parseTaggedReplies(replyText, new Set(pending.map((q) => q.questionNumber)));
    if (tagged.length > 0) {
      // A repeated tag (unusual, but not invalid) keeps only its last
      // occurrence — the same "most recent instruction wins" a human reader
      // would apply.
      const byNumber = new Map<number, string>();
      for (const t of tagged) byNumber.set(t.questionNumber, t.text);
      matches = [...byNumber.entries()].map(([questionNumber, text]) => ({
        question: pending.find((q) => q.questionNumber === questionNumber)!,
        text,
      }));
    } else if (pending.length === 1) {
      matches = [{ question: pending[0], text: replyText }];
    } else {
      // Genuinely ambiguous — more than one question open, and nothing in
      // the reply says which one this answers. Ask, rather than guess.
      try {
        const { token } = await mintInstallationToken({ appId, privateKey, installationId });
        const body = [
          `There are ${pending.length} open questions on this PR and I couldn't tell which one this answers. Reply starting with the question number, like \`2: your answer\` — you can answer more than one in the same comment by starting each answer on its own numbered line.`,
          "",
          "Open questions:",
          ...pending.map((q) => `- **${q.questionNumber}** — \`${q.findingId.split(":")[0]}\``),
        ].join("\n");
        await postIssueComment({ token, owner, repo: repoName, prNumber, body });
      } catch (err) {
        logWarn("api/github/webhook", "failed to post clarification comment for an ambiguous reply", err);
      }
      return NextResponse.json({ ok: true, skipped: "ambiguous reply — asked for the question number" });
    }
  }

  try {
    const { token } = await mintInstallationToken({ appId, privateKey, installationId });

    if (!process.env.ANTHROPIC_API_KEY) {
      return NextResponse.json({ ok: true, skipped: "AI-generated fixes aren't configured on this deployment" });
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
            : `You've used all ${entitlement.limits.llm_fix} AI fixes for this billing period — this one will need a manual fix for now.`,
      });
      return NextResponse.json({ ok: true, skipped: "quota exhausted" });
    }

    // Scheduled via after(), not awaited — this does a fresh repo fetch +
    // scan plus a (now potentially multi-round, tool-calling — see
    // llmFixClient.ts) LLM retry per matched question, which can easily
    // exceed the ~10s GitHub's webhook client waits before marking the
    // delivery failed. Found live: the work still completes successfully
    // server-side even after the client times out, but that's not something
    // to depend on — after() returns the response below immediately while
    // this keeps running in the background against the route's own 300s
    // budget. processReplyMatches never throws (own try/catch), so a
    // failure here can't retroactively affect the response already sent.
    after(() => processReplyMatches(token, owner, repoName, prNumber, matches, account));

    return NextResponse.json({ ok: true, scheduled: matches.length });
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
 * The actual re-scan + retry work for one or more answered questions on a
 * PR, split out so it can run via after() (see the call site above) instead
 * of blocking the webhook response. Best-effort and self-contained: any
 * failure is caught here, logged, and — unlike the push-triggered auto-fix
 * path, which has no PR yet to comment on — surfaced back to the user as a
 * PR comment, since they're actively waiting on a reply to a specific
 * question rather than a background scan they don't know is running.
 */
async function processReplyMatches(
  token: string,
  owner: string,
  repoName: string,
  prNumber: number,
  matches: Array<{ question: PendingQuestion; text: string }>,
  account: Account,
): Promise<void> {
  try {
    // Re-scan once, fresh at the PR's current head — every matched question
    // is on this same PR at this same head, so one scan covers all of them
    // (same "never trust stale data" posture as the rest of this route).
    const pr = await githubApiRequest<{ head: { sha: string } }>(token, `/repos/${owner}/${repoName}/pulls/${prNumber}`);
    const { repo } = await readRepoFromGitHub(token, owner, repoName, pr.head.sha);
    const result = await runScan({ repo, yes: true, fix: false, dryRun: true, format: "json", sort: "risk" });
    // Fetched fresh here (not reused from the caller's earlier check) for
    // the same reason computeFixPR.ts fetches its own — this is what each
    // retry's ceiling actually gets scaled from. Fetched once for the whole
    // batch of matched questions, not re-fetched per question — a multi-
    // question reply is rare enough that a slightly-stale ceiling on the
    // 2nd+ question isn't worth another round trip per iteration.
    const entitlement = await getEntitlement(account.id);

    const label = (questionNumber: number, text: string) => (matches.length > 1 ? `Question ${questionNumber}: ${text}` : text);
    const deferred: number[] = [];

    for (const { question, text } of matches) {
      const finding = result.findings.find((f) => f.id === question.findingId);
      if (!finding) {
        await postIssueComment({
          token,
          owner,
          repo: repoName,
          prNumber,
          body: label(question.questionNumber, "That finding isn't present in the latest scan anymore — nothing left to fix here."),
        });
        await resolvePendingQuestion(question.id);
        continue;
      }

      // Same shared bucket the manual "Open PR" flow uses (lib/rateLimit.ts)
      // — checked per matched question, since one comment answering several
      // questions spends like that many separate interactive retries, not
      // just one.
      if (!checkRateLimit(`llm-fix:${owner.toLowerCase()}`, LLM_FIX_RATE_LIMIT).allowed) {
        deferred.push(question.questionNumber);
        continue;
      }

      const model = llmFixModel();
      const budget = new LlmFixBudget(llmFixCeilingUsd(entitlement.spentUsd.llm_fix, entitlement.tier), model);
      const { fixResult, changedFile } = await generateLlmFix(finding, repo, new AnthropicLlmFixClient(model), budget, [], text);

      // v1 is one round of Q&A per finding — a continued decline gets
      // posted as the final word here, not a fresh question.
      if (fixResult.applied && changedFile) {
        await addCommitToFixPR({
          token,
          owner,
          repo: repoName,
          prNumber,
          files: [changedFile],
          commitMessage: `SlopStopper: address follow-up for ${fixResult.checkId}`,
        });
        if (fixResult.costUsd !== undefined) await recordUsage(account.id, "llm_fix", fixResult.costUsd);
        await postIssueComment({ token, owner, repo: repoName, prNumber, body: label(question.questionNumber, "Thanks — pushed a fix based on that. 👍") });
      } else {
        await postIssueComment({
          token,
          owner,
          repo: repoName,
          prNumber,
          body: label(question.questionNumber, `Still couldn't safely fix this one: ${fixResult.reason ?? "no usable fix from that answer either."}`),
        });
      }
      await resolvePendingQuestion(question.id);
    }

    if (deferred.length > 0) {
      await postIssueComment({
        token,
        owner,
        repo: repoName,
        prNumber,
        body: `Too many AI-fix requests for this account recently — question${deferred.length === 1 ? "" : "s"} ${deferred.join(", ")} will need to wait; reply again later to retry.`,
      });
    }
  } catch (err) {
    logError("api/github/webhook", "failed to process issue_comment reply in background", err);
    const message = err instanceof GitHubRepoFetchError || err instanceof GitHubPullRequestError ? err.message : undefined;
    try {
      await postIssueComment({
        token,
        owner,
        repo: repoName,
        prNumber,
        body: message ? `Couldn't retry this fix: ${message}` : "Something went wrong retrying this fix — please try replying again.",
      });
    } catch (postErr) {
      logWarn("api/github/webhook", "failed to post the failure notice itself", postErr);
    }
  }
}

/**
 * GitHub comments have no real interactive buttons — a markdown task-list
 * checkbox is the only control that's actually clickable, and toggling one
 * edits the comment in place (same mechanism Dependabot's own comment
 * commands use), firing "edited" rather than "created". This reacts to the
 * "dismiss this finding" checkbox (lib/dismissCheckbox.ts) on one of our own
 * AI-fix question comments moving either direction: checking it records a
 * dismissal (lib/dismissedFindings.ts) so this exact finding stops showing
 * up on any future scan, automated or manual, and unchecking it undoes
 * that — GitHub itself lets anyone flip the box back at any time regardless
 * of what the label says, so this has to actually behave like a toggle
 * rather than silently ignoring the second click. Either direction resolves
 * or reopens the pending question the same way.
 */
async function handleIssueCommentEdited(payload: IssueCommentEventPayload, appId: string, privateKey: string): Promise<NextResponse> {
  if (!payload.issue.pull_request) {
    return NextResponse.json({ ok: true, skipped: "comment is on an issue, not a PR" });
  }
  if (!(payload.comment.user.type === "Bot" || payload.comment.user.login.endsWith("[bot]"))) {
    return NextResponse.json({ ok: true, skipped: "not our own bot's comment" });
  }
  const transition = dismissCheckboxTransition(payload.changes?.body?.from, payload.comment.body);
  if (transition === "none") {
    return NextResponse.json({ ok: true, skipped: "no dismiss checkbox state change" });
  }

  const owner = payload.repository.owner.login;
  const repoName = payload.repository.name;
  const prNumber = payload.issue.number;

  // Deliberately not filtered to only-open questions — a checkbox
  // dismissal keeps its row around specifically so this lookup still finds
  // it when unchecked later (see findPendingQuestionByCommentId).
  const pending = await findPendingQuestionByCommentId(payload.comment.id);
  if (!pending) {
    return NextResponse.json({ ok: true, skipped: "comment isn't tied to a pending AI-fix question" });
  }

  // Same authorization posture as answering a question: only the account
  // that opened this PR can dismiss (or undo a dismissal on) a finding on
  // it. sender — not comment.user, which is always the bot — is who
  // actually toggled the box.
  const account = await getAccount(pending.accountId);
  if (!account || account.githubLogin.toLowerCase() !== payload.sender.login.toLowerCase()) {
    logWarn("api/github/webhook", `dismiss checkbox ${transition} by an unauthorized user, ignoring`, {
      owner,
      repoName,
      prNumber,
      editor: payload.sender.login,
    });
    return NextResponse.json({ ok: true, skipped: "editor isn't the account that opened this PR" });
  }

  const installationId = payload.installation?.id;
  if (!installationId) {
    logWarn("api/github/webhook", "issue_comment.edited event carried no installation id, skipping", { owner, repoName });
    return NextResponse.json({ ok: true, skipped: "no installation id on event" });
  }

  if (transition === "unchecked") {
    await removeDismissal(owner, repoName, pending.findingId);
    await undismissPendingQuestion(pending.id);
    try {
      const { token } = await mintInstallationToken({ appId, privateKey, installationId });
      await postIssueComment({
        token,
        owner,
        repo: repoName,
        prNumber,
        body: "Undone — this finding is back in play and I'll flag it again on future scans. You can still reply above to answer the question and I'll retry the fix.",
      });
    } catch (err) {
      logWarn("api/github/webhook", "failed to post undo-dismiss confirmation comment", err);
    }
    return NextResponse.json({ ok: true, dismissed: false });
  }

  await createDismissal(owner, repoName, pending.findingId);
  await dismissPendingQuestion(pending.id);

  try {
    const { token } = await mintInstallationToken({ appId, privateKey, installationId });
    await postIssueComment({
      token,
      owner,
      repo: repoName,
      prNumber,
      body: "Got it — marked as no change needed. I won't flag or ask about this finding again unless you uncheck the box above.",
    });
  } catch (err) {
    logWarn("api/github/webhook", "failed to post dismiss confirmation comment", err);
  }

  return NextResponse.json({ ok: true, dismissed: true });
}

/** GitHub's tarball/check-run APIs need an exact commit sha, but neither installation nor installation_repositories events carry one — resolved the same way createFixPullRequest.ts already does. */
async function resolveDefaultBranchHeadSha(token: string, owner: string, repoName: string): Promise<string> {
  const repoInfo = await githubApiRequest<{ default_branch: string }>(token, `/repos/${owner}/${repoName}`);
  const ref = await githubApiRequest<{ object: { sha: string } }>(
    token,
    `/repos/${owner}/${repoName}/git/ref/heads/${encodeURIComponent(repoInfo.default_branch)}`,
  );
  return ref.object.sha;
}

/**
 * Runs the exact same free-scan-plus-check-run (and, for subscribed
 * accounts, the automatic AI-fix PR) pipeline a push already triggers —
 * fired once per newly-connected repo instead, so a user sees a real result
 * right after connecting instead of needing a throwaway push just to kick
 * the automatic scan off. Sequential, not Promise.all — see
 * MAX_REPOS_TO_SCAN_ON_CONNECT's own comment for why a multi-repo install
 * isn't scanned in parallel.
 */
async function scanNewlyConnectedRepos(appId: string, privateKey: string, installationId: number, repos: InstallationRepoRef[]): Promise<void> {
  const capped = repos.slice(0, MAX_REPOS_TO_SCAN_ON_CONNECT);
  if (repos.length > capped.length) {
    logWarn("api/github/webhook", `installation granted ${repos.length} repos, only scanning the first ${capped.length} on connect`, { installationId });
  }

  let token: string;
  try {
    ({ token } = await mintInstallationToken({ appId, privateKey, installationId }));
  } catch (err) {
    logError("api/github/webhook", "failed to mint installation token for connect-scan", err);
    return;
  }

  for (const repoRef of capped) {
    const [owner, repoName] = repoRef.full_name.split("/");
    try {
      const headSha = await resolveDefaultBranchHeadSha(token, owner, repoName);
      const { repo } = await readRepoFromGitHub(token, owner, repoName, headSha);
      const { findings } = await scanAndReport(token, owner, repoName, headSha, repo, true);
      await attemptAutoFixPR(token, owner, repoName, { repo, findings });
      logWarn("api/github/webhook", "connect-scan finished for one repo", { owner, repoName });
    } catch (err) {
      // One repo failing (empty repo, permissions edge case, huge monorepo)
      // shouldn't stop the rest of a multi-repo install from being scanned.
      logWarn("api/github/webhook", "connect-scan failed for one repo, continuing with the rest", { owner, repoName, err });
    }
  }
}

async function handleInstallationEvent(payload: InstallationEventPayload, appId: string, privateKey: string): Promise<NextResponse> {
  if (payload.action !== "created") {
    return NextResponse.json({ ok: true, skipped: `installation action "${payload.action}" not handled` });
  }
  const repos = payload.repositories ?? [];
  if (repos.length === 0) {
    return NextResponse.json({ ok: true, skipped: "no repositories granted" });
  }
  // Deferred the same way attemptAutoFixPR is on the push path — scanning
  // even a handful of repos, each with its own possible AI-fix PR attempt,
  // can easily exceed the ~10s GitHub's webhook client waits for a response.
  after(() => scanNewlyConnectedRepos(appId, privateKey, payload.installation.id, repos));
  return NextResponse.json({ ok: true, scheduled: true, repoCount: repos.length });
}

async function handleInstallationRepositoriesEvent(payload: InstallationRepositoriesEventPayload, appId: string, privateKey: string): Promise<NextResponse> {
  if (payload.action !== "added") {
    return NextResponse.json({ ok: true, skipped: `installation_repositories action "${payload.action}" not handled` });
  }
  const repos = payload.repositories_added ?? [];
  if (repos.length === 0) {
    return NextResponse.json({ ok: true, skipped: "no repositories added" });
  }
  after(() => scanNewlyConnectedRepos(appId, privateKey, payload.installation.id, repos));
  return NextResponse.json({ ok: true, scheduled: true, repoCount: repos.length });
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
 *
 * Always called via next/server's after(), never awaited inline in the
 * request path — found live: GitHub's own webhook client gives up waiting
 * for a response after ~10s ("context deadline exceeded"), and a scan plus
 * several sequential LLM fix-generation calls (computeLlmFixesForPR.ts) can
 * easily take longer than that. after() lets the free scan + check run
 * return a response to GitHub immediately, while this keeps running in the
 * background against the same maxDuration budget.
 *
 * Takes the push handler's own already-fetched repo/findings (post
 * dismissed-findings filtering) rather than re-fetching and re-scanning —
 * found live that for a real ~40MB repo, that redundant second pass was a
 * meaningful chunk of why the whole attempt could run long enough to hit
 * even the bumped 300s function timeout.
 */
async function attemptAutoFixPR(token: string, owner: string, repoName: string, precomputed: { repo: RepoHandle; findings: Finding[] }): Promise<void> {
  try {
    // account.githubLogin = owner is the stand-in for a real
    // installation-to-account mapping (see accounts.ts) — an app can be
    // installed on a repo whose owner never signed into the web app at all,
    // which is an expected, silent no-op here. Applies to both modes below —
    // an automated action on behalf of an install with no corresponding
    // platform account is a surprise either way, PR or issue.
    const account = await getAccountByGithubLogin(owner);
    if (!account) return;

    // Same tier gate for both modes — "issue" mode is an alternative to the
    // paid auto-fix-PR flow, not a new free-tier feature; a free account
    // still gets no automated push-triggered action at all, same as today.
    const entitlement = await getEntitlement(account.id);
    if (entitlement.tier === "free") return;

    const mode = await getFixMode(owner, repoName);

    if (mode === "issue") {
      const result = await computeFindingsIssue({ token, owner, repoName, findings: precomputed.findings });
      if (result.opened) {
        logWarn("api/github/webhook", "findings issue opened", { owner, repoName, issueUrl: result.issueUrl });
      }
      return;
    }

    if (entitlement.remaining.llm_fix <= 0) return;

    if (!process.env.ANTHROPIC_API_KEY) return;

    // Same shared bucket every other LLM-fix trigger uses (manual button,
    // reply-triggered retry) — a burst of pushes competes for the same
    // per-account budget rather than getting its own separate allowance.
    if (!checkRateLimit(`llm-fix:${owner.toLowerCase()}`, LLM_FIX_RATE_LIMIT).allowed) {
      logWarn("api/github/webhook", "auto-fix PR skipped: rate limited", { owner, repoName });
      return;
    }

    const result = await computeFixPR({ token, owner, repoName, includeLlmFixes: true, accountId: account.id, precomputed });
    if (result.opened) {
      logWarn("api/github/webhook", "auto-fix PR opened", { owner, repoName, prUrl: result.prUrl });
    } else if (!result.reused) {
      logWarn("api/github/webhook", "auto-fix PR not opened", { owner, repoName, reason: result.llmFixesSkippedReason });
    }
  } catch (err) {
    // Never lets a fix-PR/issue failure affect the push event's own response —
    // the free scan + check run above has already succeeded by this point.
    logWarn("api/github/webhook", "auto-fix PR attempt failed", err);
  }
}

/**
 * The static-scan-plus-check-run sequence shared by both the fast
 * synchronous path (no live URL configured — unchanged from before this
 * feature existed) and the deferred path (a live URL is configured, so
 * this runs inside an after() callback instead — see the POST handler's
 * live-URL branch). `url`/`chromiumLaunch` are only set on that deferred
 * path; omitted here, this is exactly the static-only scan it always was.
 *
 * `persist` controls whether this scan overwrites getPreviousScan's result
 * — the same row /report/[owner]/[repo] reads as "the current state."
 * Every caller still needs the Check Run posted on headSha regardless of
 * which ref that is, but only a push to the default branch (or the
 * connect-time scan, which explicitly resolves the default branch's head)
 * should update "the current state": found live that opening a fix PR
 * fires its own pull_request webhook event, which scanned that PR's own
 * (already-fixed) branch and silently overwrote the report page with a
 * scan of code nobody had merged yet — a fix PR sitting unreviewed would
 * make the report look like the fixes already landed.
 */
async function scanAndReport(
  token: string,
  owner: string,
  repoName: string,
  headSha: string,
  repo: RepoHandle,
  persist: boolean,
  url?: string,
  chromiumLaunch?: ChromiumLaunch,
): Promise<{ checkRunUrl: string; findings: Finding[] }> {
  const result = await runScan({ repo, url, chromiumLaunch, yes: true, fix: false, dryRun: true, format: "json", sort: "risk" });

  // A finding confirmed "no change needed" (see lib/dismissedFindings.ts)
  // doesn't count toward the score or appear in the check run here, same
  // as it doesn't count toward the score in the interactive UI — dropped
  // before scoring/summarizing, not just hidden from a rendered list,
  // since there's no interactive view of this path to hide it in.
  const dismissedIds = await getDismissedFindingIds(owner, repoName);
  if (dismissedIds.size > 0) result.findings = result.findings.filter((f) => !dismissedIds.has(f.id));

  const ranked = rankByRiskReductionPerEffort(result.findings, { sort: "risk" });
  const readinessScore = computeReadinessScore(ranked);
  const summary = buildFindingsSummary(result.findings);

  // Read before writing this scan's own row, or the delta would compare
  // against itself.
  const previous = await getPreviousScan(owner, repoName);
  const output = buildCheckRunOutput(readinessScore, summary, previous);

  const { checkRunUrl } = await postCheckRun({ token, owner, repo: repoName, headSha, ...output });
  if (persist) await recordScan(owner, repoName, headSha, readinessScore, summary, ranked);

  return { checkRunUrl, findings: result.findings };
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

  // Idempotency guard — confirmed live that this endpoint can receive two
  // near-simultaneous requests for what GitHub's own delivery log records as
  // a single delivery (see webhook_deliveries' schema comment). Checked
  // after signature verification (so an attacker can't burn through real
  // deliveries by replaying a guessed ID) but before any event-specific
  // work, so every event type is covered, not just push.
  const deliveryId = request.headers.get("x-github-delivery");
  if (deliveryId) {
    const firstClaim = await claimWebhookDelivery(deliveryId);
    if (!firstClaim) {
      logWarn("api/github/webhook", "duplicate delivery, skipping", { deliveryId, event });
      return NextResponse.json({ ok: true, skipped: "duplicate delivery" });
    }
  }

  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  if (event === "issue_comment") {
    return handleIssueCommentEvent(payload as IssueCommentEventPayload, appId, privateKey);
  }
  if (event === "installation") {
    return handleInstallationEvent(payload as InstallationEventPayload, appId, privateKey);
  }
  if (event === "installation_repositories") {
    return handleInstallationRepositoriesEvent(payload as InstallationRepositoriesEventPayload, appId, privateKey);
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

    const savedLiveUrl = await getLiveUrl(owner, repoName);
    let liveUrl: string | undefined;
    if (savedLiveUrl) {
      // Re-checked here, not just at save time (api/github/live-url/route.ts)
      // — this is DNS-rebinding-adjacent defense-in-depth for an automated,
      // unattended trigger, not redundant paranoia.
      const guard = await checkUrlIsSafeToCrawl(savedLiveUrl);
      if (guard.allowed) liveUrl = savedLiveUrl;
      else logWarn("api/github/webhook", "saved live URL failed the SSRF pre-flight at scan time, skipping live checks", { owner, repoName, reason: guard.reason });
    }

    if (liveUrl) {
      // A cold Chromium launch plus a multi-page crawl adds real wall-clock
      // time on top of the static scan, easily enough to exceed the ~10s
      // GitHub's webhook client waits for before marking the delivery
      // failed — the same class of problem attemptAutoFixPR already works
      // around below. Defer the whole scan-through-auto-fix sequence as one
      // after() callback rather than nesting a second after() inside it —
      // nested after() calls aren't a supported pattern, and there's no
      // benefit to a further split once already running in the background.
      const chromiumLaunch = process.env.VERCEL ? await serverlessLaunchOptions() : await localLaunchOptions();
      after(async () => {
        try {
          const { findings } = await scanAndReport(token, owner, repoName, headSha, repo, isDefaultBranchPush, liveUrl, chromiumLaunch);
          if (isDefaultBranchPush) await attemptAutoFixPR(token, owner, repoName, { repo, findings });
        } catch (err) {
          logError("api/github/webhook", "deferred live-URL scan failed", err);
        }
      });
      return NextResponse.json({ ok: true, scheduled: true });
    }

    const { checkRunUrl, findings } = await scanAndReport(token, owner, repoName, headSha, repo, isDefaultBranchPush);

    // Scheduled via after(), not awaited — GitHub's webhook client times
    // out (and marks the delivery failed) if it doesn't get a response
    // within ~10s, which a scan plus several sequential LLM calls can
    // easily exceed. after() returns the response below right away while
    // this keeps running in the background; attemptAutoFixPR never throws
    // (see its own try/catch), so a failure here can't retroactively affect
    // the response already sent.
    if (isDefaultBranchPush) {
      after(() => attemptAutoFixPR(token, owner, repoName, { repo, findings }));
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
