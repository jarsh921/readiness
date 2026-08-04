import { createAppAuth } from "@octokit/auth-app";
import type { RequestInterface } from "@octokit/types";

export interface InstallationToken {
  token: string;
  expiresAt: string;
}

export interface MintInstallationTokenOptions {
  appId: string;
  privateKey: string;
  installationId: number;
  /** Override for testing — injects a fake request function so unit tests never hit the real GitHub API. Production callers omit this. */
  request?: RequestInterface;
}

/**
 * Mints a fresh installation access token (expires after 1hr, per GitHub's
 * own docs). Never cached across requests — this app is stateless/serverless
 * anyway (each invocation is a fresh process), so cross-invocation caching
 * would buy nothing and adds staleness risk for no benefit. Matches the
 * existing "no persistent state" posture already used for the trial cookie.
 */
export async function mintInstallationToken(options: MintInstallationTokenOptions): Promise<InstallationToken> {
  // @octokit/auth-app builds its internal state via Object.assign(defaults,
  // options, ...) — Object.assign copies a key even when its value is
  // undefined, so explicitly passing `request: undefined` clobbers the
  // library's own correctly-computed default request function instead of
  // falling back to it. Only include the key at all when actually overriding
  // it (tests do; production callers never do).
  const auth = createAppAuth({
    appId: options.appId,
    privateKey: options.privateKey,
    ...(options.request ? { request: options.request } : {}),
  });
  const authentication = await auth({ type: "installation", installationId: options.installationId });
  return { token: authentication.token, expiresAt: authentication.expiresAt };
}
