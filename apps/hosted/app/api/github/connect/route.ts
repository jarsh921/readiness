import { NextResponse } from "next/server";
import { PENDING_INSTALL_COOKIE_NAME, createPendingInstallCookieValue } from "../../../lib/githubInstallCookie";

export const runtime = "nodejs";

export async function GET() {
  const slug = process.env.GITHUB_APP_SLUG;
  if (!slug) {
    return NextResponse.json({ error: "GitHub connection isn't configured on this deployment." }, { status: 503 });
  }

  const response = NextResponse.redirect(`https://github.com/apps/${slug}/installations/new`);
  response.cookies.set(PENDING_INSTALL_COOKIE_NAME, createPendingInstallCookieValue(), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 10, // only needs to survive the round-trip to GitHub and back
  });
  return response;
}
