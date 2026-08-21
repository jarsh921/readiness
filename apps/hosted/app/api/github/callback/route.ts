import { NextResponse, type NextRequest } from "next/server";
import { PENDING_INSTALL_COOKIE_NAME, GITHUB_INSTALL_COOKIE_NAME, isValidPendingInstallCookie, serializeGithubInstall } from "../../../lib/githubInstallCookie";
import { SESSION_COOKIE_NAME, serializeSession, getOrCreateAccount } from "../../../lib/accounts";
import { logWarn, logError } from "../../../lib/log";

export const runtime = "nodejs";

interface OAuthTokenResponse {
  access_token?: string;
}

interface UserInstallation {
  id: number;
}

interface GitHubUser {
  id: number;
  login: string;
}

/**
 * The App's configured Setup URL AND OAuth callback (same URL serves both,
 * since "request user authorization during installation" is checked on the
 * App itself). GitHub's own docs warn installation_id here is spoofable and
 * non-secret — this route never trusts it alone. It's only accepted after
 * exchanging the accompanying OAuth code for a user access token and
 * confirming that user's own GET /user/installations actually includes this
 * installation_id.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  // Present when GitHub routed the user through a fresh install
  // (/apps/{slug}/installations/new); absent when they came through the
  // plain OAuth-authorize entry point because the App was already installed
  // on their account (api/github/connect's normal path — see the comment
  // there). Either way `code` is required; installationId gets resolved
  // below from the verified /user/installations call when the query string
  // doesn't supply one.
  const installationIdRaw = url.searchParams.get("installation_id");
  const code = url.searchParams.get("code");

  function redirectError(reason: string, cause?: unknown) {
    logWarn("api/github/callback", `redirecting with connectError=${reason}`, cause);
    const target = new URL("/", request.url);
    target.searchParams.set("connectError", reason);
    return NextResponse.redirect(target);
  }

  if (!isValidPendingInstallCookie(request.cookies.get(PENDING_INSTALL_COOKIE_NAME)?.value)) {
    return redirectError("expired");
  }
  if (!code) {
    return redirectError("incomplete");
  }

  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return redirectError("not-configured");
  }

  let userToken: string;
  try {
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      signal: AbortSignal.timeout(10_000),
    });
    const tokenData = (await tokenResponse.json()) as OAuthTokenResponse;
    if (!tokenData.access_token) return redirectError("oauth-failed", "no access_token in response");
    userToken = tokenData.access_token;
  } catch (err) {
    return redirectError("oauth-failed", err);
  }

  // Ownership verification — the load-bearing security check. Never skip
  // this: installation_id from the query string is attacker-controllable,
  // and without this check anyone could pass another org's real
  // installation_id and have this route read that org's private repos.
  let ownedInstallationIds: number[];
  try {
    const installationsResponse = await fetch("https://api.github.com/user/installations", {
      headers: {
        Authorization: `Bearer ${userToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!installationsResponse.ok) return redirectError("verify-failed", `GET /user/installations -> ${installationsResponse.status}`);
    const data = (await installationsResponse.json()) as { installations: UserInstallation[] };
    ownedInstallationIds = data.installations.map((installation) => installation.id);
  } catch (err) {
    return redirectError("verify-failed", err);
  }

  // GET /user/installations, authenticated with userToken, is inherently
  // scoped to installations of THIS App that this user can access — so it's
  // trustworthy on its own for resolving which installation to use, not
  // just for checking a query-supplied id against.
  let installationId: number;
  if (installationIdRaw) {
    const parsed = Number(installationIdRaw);
    if (!Number.isFinite(parsed)) return redirectError("invalid");
    if (!ownedInstallationIds.includes(parsed)) return redirectError("not-yours");
    installationId = parsed;
  } else if (ownedInstallationIds.length === 1) {
    installationId = ownedInstallationIds[0];
  } else if (ownedInstallationIds.length === 0) {
    return redirectError("no-installation");
  } else {
    // Same GitHub user has this App installed on more than one account/org
    // they can access — nothing in this OAuth-only flow says which one they
    // meant, so ask them to go through /apps/{slug}/installations/new
    // instead, which does carry an explicit installation_id.
    return redirectError("ambiguous-installation");
  }

  // Connecting a repo doubles as signing in — there's no separate "Sign in
  // with GitHub" flow. Best-effort: a failure here shouldn't block the
  // GitHub connection itself (that already succeeded above), it just means
  // no account/session gets created this time — logged, not fatal.
  let sessionCookieValue: string | undefined;
  try {
    const userResponse = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${userToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (userResponse.ok) {
      const user = (await userResponse.json()) as GitHubUser;
      const account = await getOrCreateAccount(user.id, user.login);
      sessionCookieValue = serializeSession({ accountId: account.id, issuedAt: Date.now() });
    } else {
      logWarn("api/github/callback", `GET /user -> ${userResponse.status}, skipping account creation`);
    }
  } catch (err) {
    logError("api/github/callback", "failed to create/load account", err);
  }

  const response = NextResponse.redirect(new URL("/?connected=1", request.url));
  response.cookies.set(GITHUB_INSTALL_COOKIE_NAME, serializeGithubInstall({ installationId, verifiedAt: Date.now() }), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 30,
  });
  if (sessionCookieValue) {
    response.cookies.set(SESSION_COOKIE_NAME, sessionCookieValue, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  response.cookies.delete(PENDING_INSTALL_COOKIE_NAME);
  return response;
}
