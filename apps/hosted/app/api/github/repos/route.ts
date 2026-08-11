import { NextResponse, type NextRequest } from "next/server";
import { mintInstallationToken } from "@readiness/scanner";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../../lib/githubInstallCookie";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";

interface InstallationRepo {
  full_name: string;
  private: boolean;
  homepage: string | null;
}

/** Serves both "is GitHub connected" status and the repo-picker's data — the client needs both anyway, and both require the same cookie check + token mint. */
export async function GET(request: NextRequest) {
  const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  if (!installState) {
    return NextResponse.json({ connected: false });
  }

  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) {
    return NextResponse.json({ connected: false, error: "GitHub connection isn't configured on this deployment." });
  }

  try {
    const { token } = await mintInstallationToken({ appId, privateKey, installationId: installState.installationId });
    const reposResponse = await fetch("https://api.github.com/installation/repositories", {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!reposResponse.ok) {
      logWarn("api/github/repos", "installation repositories fetch failed", `GET /installation/repositories -> ${reposResponse.status}`);
      return NextResponse.json({ connected: true, repos: [], installationId: installState.installationId, error: "Couldn't list repositories for this installation." });
    }
    const data = (await reposResponse.json()) as { repositories: InstallationRepo[] };
    return NextResponse.json({
      connected: true,
      repos: data.repositories.map((r) => ({ fullName: r.full_name, private: r.private, homepage: r.homepage || undefined })),
      // Lets the client deep-link straight to GitHub's own
      // "Configure" page for this installation (github.com/settings/
      // installations/{id}) — the only place a repo can actually be
      // added to or removed from the app's access, since GitHub has no
      // API for a third-party app to request more repos on its own.
      installationId: installState.installationId,
    });
  } catch (err) {
    logError("api/github/repos", "failed to list repositories", err);
    const message = err instanceof Error ? err.message : "Couldn't list repositories.";
    return NextResponse.json({ connected: true, repos: [], installationId: installState.installationId, error: message });
  }
}
