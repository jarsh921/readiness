import { NextResponse, type NextRequest } from "next/server";
import {
  runScan,
  readRepoFromGitHub,
  GitHubRepoFetchError,
  mintInstallationToken,
  computeFixesForPR,
  createFixPullRequest,
  findOpenFixPullRequest,
  GitHubPullRequestError,
} from "@readiness/scanner";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../../lib/githubInstallCookie";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";
// A repo fetch + full scan + a handful of GitHub write calls — same
// generous headroom as /api/scan for the same reasons.
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  let body: { owner?: unknown; repo?: unknown };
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
    // prior run is still open, reuse it instead of opening a duplicate.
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
    if (fixableFindings.length === 0) {
      return NextResponse.json({ opened: false, reason: "No auto-fixable findings for this repo right now." });
    }

    const { changedFiles } = await computeFixesForPR(fixableFindings, repo);
    if (changedFiles.length === 0) {
      return NextResponse.json({ opened: false, reason: "Every auto-fixable finding was already addressed or couldn't be applied safely." });
    }

    const checkIds = [...new Set(fixableFindings.map((f) => f.checkId))];
    const { prUrl } = await createFixPullRequest({
      token,
      owner,
      repo: repoName,
      files: changedFiles,
      title: `readiness: apply ${changedFiles.length} auto-fix${changedFiles.length === 1 ? "" : "es"}`,
      body: [
        "Opened automatically by [readiness](https://github.com/apps/stopslop-scanner) after a scan.",
        "",
        `Addresses: ${checkIds.join(", ")}`,
        "",
        `Files changed: ${changedFiles.map((f) => `\`${f.path}\``).join(", ")}`,
      ].join("\n"),
    });

    return NextResponse.json({ opened: true, prUrl, filesChanged: changedFiles.map((f) => f.path) });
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
