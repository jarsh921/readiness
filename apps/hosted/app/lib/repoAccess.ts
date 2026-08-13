import { mintInstallationToken, githubApiRequest } from "@readiness/scanner";

/**
 * Verifies the connected installation actually has access to owner/repo by
 * asking GitHub directly (a cheap metadata fetch) rather than trusting a
 * client-supplied or URL-supplied owner/repo outright — same posture as
 * every other route that mints a token and lets a real GitHub API call be
 * the authorization check, not an app-level allowlist. Throws
 * GitHubPullRequestError (via githubApiRequest) when the installation can't
 * see that repo — callers should treat that as "access denied," not a
 * generic 500.
 *
 * Originally lived only in api/github/findings/dismiss/route.ts; extracted
 * here once /report/[owner]/[repo]/page.tsx needed the exact same check —
 * this is a security-relevant authorization decision, worth having in
 * exactly one place rather than two copies that could quietly drift.
 */
export async function assertRepoAccess(appId: string, privateKey: string, installationId: number, owner: string, repo: string): Promise<string> {
  const { token } = await mintInstallationToken({ appId, privateKey, installationId });
  await githubApiRequest(token, `/repos/${owner}/${repo}`);
  return token;
}
