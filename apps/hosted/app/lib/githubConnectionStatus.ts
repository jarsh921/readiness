import { mintInstallationToken } from "@readiness/scanner";
import { parseGithubInstall } from "./githubInstallCookie";
import { logError, logWarn } from "./log";

export interface GithubRepoInfo {
  fullName: string;
  private: boolean;
  /** GitHub repo "Website" field, if set — used to prefill the live-URL field, since it's often already accurate for Vercel-style deploys. */
  homepage?: string;
}

export interface GithubConnectionStatus {
  connected: boolean;
  repos?: GithubRepoInfo[];
  /** Lets the client deep-link to GitHub's own "Configure" page — the only place a repo can be added to or removed from the app's access. */
  installationId?: number;
  error?: string;
}

/**
 * The two real GitHub API calls (mint an installation token, then list its
 * repos) behind both api/github/repos/route.ts and the homepage's own
 * server-side prefetch (see app/page.tsx) — extracted so the page's Server
 * Component can call this directly, in-process, instead of the page making
 * an HTTP round-trip to its own API route just to get data it could compute
 * itself. No caching here: an installation token is short-lived and this is
 * inherently per-visitor (keyed by their own install cookie), unlike the
 * publicly-cacheable showcase PR fetch.
 */
export async function getGithubConnectionStatus(cookieValue: string | undefined): Promise<GithubConnectionStatus> {
  const installState = parseGithubInstall(cookieValue);
  if (!installState) return { connected: false };

  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) {
    return { connected: false, error: "GitHub connection isn't configured on this deployment." };
  }

  try {
    const { token } = await mintInstallationToken({ appId, privateKey, installationId: installState.installationId });
    const reposResponse = await fetch("https://api.github.com/installation/repositories", {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!reposResponse.ok) {
      logWarn("lib/githubConnectionStatus", "installation repositories fetch failed", `GET /installation/repositories -> ${reposResponse.status}`);
      return { connected: true, repos: [], installationId: installState.installationId, error: "Couldn't list repositories for this installation." };
    }
    const data = (await reposResponse.json()) as { repositories: Array<{ full_name: string; private: boolean; homepage: string | null }> };
    return {
      connected: true,
      repos: data.repositories.map((r) => ({ fullName: r.full_name, private: r.private, homepage: r.homepage || undefined })),
      installationId: installState.installationId,
    };
  } catch (err) {
    logError("lib/githubConnectionStatus", "failed to list repositories", err);
    const message = err instanceof Error ? err.message : "Couldn't list repositories.";
    return { connected: true, repos: [], installationId: installState.installationId, error: message };
  }
}
