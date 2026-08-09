import { NextResponse, type NextRequest } from "next/server";
import type { Finding } from "@readiness/core";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";
import { mintInstallationToken, readRepoFromGitHub, GitHubRepoFetchError, runScan, postCheckRun, GitHubPullRequestError } from "@readiness/scanner";
import { verifyGithubWebhookSignature } from "../../../lib/githubWebhook";
import { getPreviousScan, recordScan, type FindingsSummary, type ScanRecord } from "../../../lib/scans";
import { severityTier, effectiveSeverity } from "../../../lib/severity";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";
// A repo fetch + full static scan + a Checks API call — same generous
// headroom as create-fix-pr's own bump to 120, though this route never
// calls an LLM so it should finish well inside that in practice.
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

const SCANNED_PULL_REQUEST_ACTIONS = new Set(["opened", "synchronize", "reopened"]);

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

  let owner: string;
  let repoName: string;
  let headSha: string;
  let installationId: number | undefined;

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
  } else {
    return NextResponse.json({ ok: true, skipped: `event "${event}" not handled` });
  }

  if (!installationId) {
    logWarn("api/github/webhook", "event carried no installation id, skipping", { owner, repoName });
    return NextResponse.json({ ok: true, skipped: "no installation id on event" });
  }

  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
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
