import { NextResponse, type NextRequest } from "next/server";
import { PENDING_INSTALL_COOKIE_NAME, createPendingInstallCookieValue } from "../../../lib/githubInstallCookie";
import { logWarn } from "../../../lib/log";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  if (!clientId) {
    logWarn("api/github/connect", "GITHUB_APP_CLIENT_ID not configured");
    return NextResponse.json({ error: "GitHub connection isn't configured on this deployment." }, { status: 503 });
  }

  // Deliberately the OAuth authorize URL, not /apps/{slug}/installations/new
  // — the latter dead-ends (shows an "already installed" page with no
  // redirect back to us) whenever the App is already installed on the
  // user's account, which is the common case for a returning user in a new
  // browser/session. Since this App has "Request user authorization during
  // installation" enabled, /login/oauth/authorize handles both cases
  // uniformly: prompts install-then-authorize for a first-time user, or just
  // a quick authorize (no install prompt) for an existing installation —
  // either way it redirects back to our callback with a `code`.
  const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", `${new URL(request.url).origin}/api/github/callback`);

  const response = NextResponse.redirect(authorizeUrl.toString());
  response.cookies.set(PENDING_INSTALL_COOKIE_NAME, createPendingInstallCookieValue(), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 10, // only needs to survive the round-trip to GitHub and back
  });
  return response;
}
