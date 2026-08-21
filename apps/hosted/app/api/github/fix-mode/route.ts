import { NextResponse, type NextRequest } from "next/server";
import { mintInstallationToken, githubApiRequest, GitHubPullRequestError } from "@readiness/scanner";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../../lib/githubInstallCookie";
import { getFixMode, setFixMode, type FixMode } from "../../../lib/repoFixModes";
import { logError, logWarn } from "../../../lib/log";
import { checkRateLimit, getClientIp } from "../../../lib/rateLimit";

export const runtime = "nodejs";

/** Same posture as api/github/live-url/route.ts: a real GitHub API call is the authorization check, not an app-level allowlist. */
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
  const rateLimit = checkRateLimit(`github-fix-mode:${getClientIp(request)}`, { limit: 30, windowMs: 60_000 });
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
    const mode = await getFixMode(owner, repo);
    return NextResponse.json({ mode });
  } catch (err) {
    if (err instanceof GitHubPullRequestError) {
      logWarn("api/github/fix-mode", "repo access check rejected", err.message);
      return NextResponse.json({ error: "That repo isn't accessible through your connected GitHub installation." }, { status: 403 });
    }
    logError("api/github/fix-mode", "failed to read fix mode", err);
    const message = err instanceof Error ? err.message : "Couldn't load that.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

interface SetFixModeBody {
  owner?: unknown;
  repo?: unknown;
  mode?: unknown;
}

const VALID_MODES: FixMode[] = ["pr", "issue"];

export async function POST(request: NextRequest) {
  const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  if (!installState) {
    return NextResponse.json({ error: "GitHub isn't connected (or the connection expired) — reconnect and try again." }, { status: 400 });
  }

  const rateLimit = checkRateLimit(`github-fix-mode:${getClientIp(request)}`, { limit: 30, windowMs: 60_000 });
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: "Too many requests — try again shortly." }, { status: 429 });
  }

  let body: SetFixModeBody;
  try {
    body = await request.json();
  } catch (err) {
    logWarn("api/github/fix-mode", "invalid request body", err);
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const owner = typeof body.owner === "string" ? body.owner.trim() : "";
  const repo = typeof body.repo === "string" ? body.repo.trim() : "";
  const mode = typeof body.mode === "string" ? body.mode.trim() : "";
  if (!owner || !repo || !VALID_MODES.includes(mode as FixMode)) {
    return NextResponse.json({ error: "Missing owner/repo, or mode must be 'pr' or 'issue'." }, { status: 400 });
  }

  const config = getGithubConfig();
  if (!config) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  try {
    await assertRepoAccess(config.appId, config.privateKey, installState.installationId, owner, repo);
    await setFixMode(owner, repo, mode as FixMode);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof GitHubPullRequestError) {
      logWarn("api/github/fix-mode", "repo access check rejected", err.message);
      return NextResponse.json({ error: "That repo isn't accessible through your connected GitHub installation." }, { status: 403 });
    }
    logError("api/github/fix-mode", "failed to save fix mode", err);
    const message = err instanceof Error ? err.message : "Couldn't save that.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
