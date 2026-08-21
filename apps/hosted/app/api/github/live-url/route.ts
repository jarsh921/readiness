import { NextResponse, type NextRequest } from "next/server";
import { mintInstallationToken, githubApiRequest, GitHubPullRequestError, checkUrlIsSafeToCrawl } from "@readiness/scanner";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../../lib/githubInstallCookie";
import { getLiveUrl, setLiveUrl, removeLiveUrl } from "../../../lib/repoLiveUrls";
import { logError, logWarn } from "../../../lib/log";
import { checkRateLimit, getClientIp } from "../../../lib/rateLimit";

export const runtime = "nodejs";

/** Same posture as api/github/findings/dismiss/route.ts: a real GitHub API call is the authorization check, not an app-level allowlist. */
async function assertRepoAccess(appId: string, privateKey: string, installationId: number, owner: string, repo: string): Promise<void> {
  const { token } = await mintInstallationToken({ appId, privateKey, installationId });
  await githubApiRequest(token, `/repos/${owner}/${repo}`);
}

function getGithubConfig(): { appId: string; privateKey: string } | undefined {
  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  return appId && privateKey ? { appId, privateKey } : undefined;
}

export async function GET(request: NextRequest) {
  const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  if (!installState) {
    return NextResponse.json({ error: "GitHub isn't connected (or the connection expired) — reconnect and try again." }, { status: 400 });
  }

  // assertRepoAccess below spends a real call against the shared GitHub
  // App's own rate limit — bound how fast one client can burn through it.
  const rateLimit = checkRateLimit(`github-live-url:${getClientIp(request)}`, { limit: 30, windowMs: 60_000 });
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: "Too many requests — try again shortly." }, { status: 429 });
  }

  const owner = request.nextUrl.searchParams.get("owner")?.trim();
  const repo = request.nextUrl.searchParams.get("repo")?.trim();
  if (!owner || !repo) {
    return NextResponse.json({ error: "Missing owner/repo." }, { status: 400 });
  }

  const config = getGithubConfig();
  if (!config) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  try {
    await assertRepoAccess(config.appId, config.privateKey, installState.installationId, owner, repo);
    const liveUrl = await getLiveUrl(owner, repo);
    return NextResponse.json({ liveUrl: liveUrl ?? null });
  } catch (err) {
    if (err instanceof GitHubPullRequestError) {
      logWarn("api/github/live-url", "repo access check rejected", err.message);
      return NextResponse.json({ error: "That repo isn't accessible through your connected GitHub installation." }, { status: 403 });
    }
    logError("api/github/live-url", "failed to read live URL", err);
    const message = err instanceof Error ? err.message : "Couldn't load that.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

interface SetLiveUrlBody {
  owner?: unknown;
  repo?: unknown;
  liveUrl?: unknown;
}

export async function POST(request: NextRequest) {
  const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  if (!installState) {
    return NextResponse.json({ error: "GitHub isn't connected (or the connection expired) — reconnect and try again." }, { status: 400 });
  }

  const rateLimit = checkRateLimit(`github-live-url:${getClientIp(request)}`, { limit: 30, windowMs: 60_000 });
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: "Too many requests — try again shortly." }, { status: 429 });
  }

  let body: SetLiveUrlBody;
  try {
    body = await request.json();
  } catch (err) {
    logWarn("api/github/live-url", "invalid request body", err);
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const owner = typeof body.owner === "string" ? body.owner.trim() : "";
  const repo = typeof body.repo === "string" ? body.repo.trim() : "";
  const liveUrl = typeof body.liveUrl === "string" ? body.liveUrl.trim() : "";
  if (!owner || !repo || !liveUrl) {
    return NextResponse.json({ error: "Missing owner/repo/liveUrl." }, { status: 400 });
  }

  const config = getGithubConfig();
  if (!config) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  // This URL will later be crawled unattended by the webhook on every push —
  // a genuinely public, automated trigger — so it needs the same SSRF
  // pre-flight the manual scan form already requires, not a lighter check
  // just because a human is setting it interactively right now.
  const guard = await checkUrlIsSafeToCrawl(liveUrl);
  if (!guard.allowed) {
    return NextResponse.json({ error: `That URL can't be used for automatic scans: ${guard.reason}` }, { status: 400 });
  }

  try {
    await assertRepoAccess(config.appId, config.privateKey, installState.installationId, owner, repo);
    await setLiveUrl(owner, repo, liveUrl);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof GitHubPullRequestError) {
      logWarn("api/github/live-url", "repo access check rejected", err.message);
      return NextResponse.json({ error: "That repo isn't accessible through your connected GitHub installation." }, { status: 403 });
    }
    logError("api/github/live-url", "failed to save live URL", err);
    const message = err instanceof Error ? err.message : "Couldn't save that.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

interface RemoveLiveUrlBody {
  owner?: unknown;
  repo?: unknown;
}

export async function DELETE(request: NextRequest) {
  const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  if (!installState) {
    return NextResponse.json({ error: "GitHub isn't connected (or the connection expired) — reconnect and try again." }, { status: 400 });
  }

  const rateLimit = checkRateLimit(`github-live-url:${getClientIp(request)}`, { limit: 30, windowMs: 60_000 });
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: "Too many requests — try again shortly." }, { status: 429 });
  }

  let body: RemoveLiveUrlBody;
  try {
    body = await request.json();
  } catch (err) {
    logWarn("api/github/live-url", "invalid request body", err);
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const owner = typeof body.owner === "string" ? body.owner.trim() : "";
  const repo = typeof body.repo === "string" ? body.repo.trim() : "";
  if (!owner || !repo) {
    return NextResponse.json({ error: "Missing owner/repo." }, { status: 400 });
  }

  const config = getGithubConfig();
  if (!config) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  try {
    await assertRepoAccess(config.appId, config.privateKey, installState.installationId, owner, repo);
    await removeLiveUrl(owner, repo);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof GitHubPullRequestError) {
      logWarn("api/github/live-url", "repo access check rejected", err.message);
      return NextResponse.json({ error: "That repo isn't accessible through your connected GitHub installation." }, { status: 403 });
    }
    logError("api/github/live-url", "failed to remove live URL", err);
    const message = err instanceof Error ? err.message : "Couldn't remove that.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
