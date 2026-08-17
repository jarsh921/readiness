import { NextResponse, type NextRequest } from "next/server";
import { GITHUB_INSTALL_COOKIE_NAME } from "../../../lib/githubInstallCookie";
import { getGithubConnectionStatus } from "../../../lib/githubConnectionStatus";

export const runtime = "nodejs";

/** Serves both "is GitHub connected" status and the repo-picker's data — the client needs both anyway, and both require the same cookie check + token mint. Still used by the account page's own client-side fetch (see components/GithubRepoSettings.tsx); the homepage prefetches the same data server-side instead (see app/page.tsx) via the same getGithubConnectionStatus this delegates to. */
export async function GET(request: NextRequest) {
  const status = await getGithubConnectionStatus(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
  return NextResponse.json(status);
}
