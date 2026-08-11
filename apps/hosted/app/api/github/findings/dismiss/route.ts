import { NextResponse, type NextRequest } from "next/server";
import { mintInstallationToken, githubApiRequest, GitHubPullRequestError } from "@readiness/scanner";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../../../lib/githubInstallCookie";
import { createDismissal, removeDismissal } from "../../../../lib/dismissedFindings";
import { logError, logWarn } from "../../../../lib/log";

export const runtime = "nodejs";

interface DismissRequestBody {
  owner?: unknown;
  repo?: unknown;
  findingId?: unknown;
}

function parseBody(body: DismissRequestBody): { owner: string; repo: string; findingId: string } | undefined {
  const owner = typeof body.owner === "string" ? body.owner.trim() : "";
  const repo = typeof body.repo === "string" ? body.repo.trim() : "";
  const findingId = typeof body.findingId === "string" ? body.findingId.trim() : "";
  if (!owner || !repo || !findingId) return undefined;
  return { owner, repo, findingId };
}

/**
 * Verifies the connected installation actually has access to owner/repo by
 * asking GitHub directly (a cheap metadata fetch) rather than trusting the
 * client-supplied owner/repo outright — same posture as every other route
 * that mints a token and lets a real GitHub API call be the authorization
 * check, not an app-level allowlist.
 */
async function assertRepoAccess(appId: string, privateKey: string, installationId: number, owner: string, repo: string): Promise<string> {
  const { token } = await mintInstallationToken({ appId, privateKey, installationId });
  await githubApiRequest(token, `/repos/${owner}/${repo}`);
  return token;
}

async function handle(request: NextRequest, action: "dismiss" | "undo"): Promise<NextResponse> {
  const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  if (!installState) {
    return NextResponse.json({ error: "GitHub isn't connected (or the connection expired) — reconnect and try again." }, { status: 400 });
  }

  let body: DismissRequestBody;
  try {
    body = await request.json();
  } catch (err) {
    logWarn(`api/github/findings/dismiss`, "invalid request body", err);
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const parsed = parseBody(body);
  if (!parsed) {
    return NextResponse.json({ error: "Missing owner/repo/findingId." }, { status: 400 });
  }

  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) {
    return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
  }

  try {
    await assertRepoAccess(appId, privateKey, installState.installationId, parsed.owner, parsed.repo);
    if (action === "dismiss") {
      await createDismissal(parsed.owner, parsed.repo, parsed.findingId);
    } else {
      await removeDismissal(parsed.owner, parsed.repo, parsed.findingId);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof GitHubPullRequestError) {
      logWarn("api/github/findings/dismiss", "repo access check rejected", err.message);
      return NextResponse.json({ error: "That repo isn't accessible through your connected GitHub installation." }, { status: 403 });
    }
    logError("api/github/findings/dismiss", `failed to ${action} finding`, err);
    const message = err instanceof Error ? err.message : "Couldn't save that.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  return handle(request, "dismiss");
}

export async function DELETE(request: NextRequest) {
  return handle(request, "undo");
}
