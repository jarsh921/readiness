import { cookies } from "next/headers";
import { HomeClient } from "./components/HomeClient";
import { fetchShowcasePr, toPublicShowcasePr } from "./lib/showcasePr";
import { GITHUB_INSTALL_COOKIE_NAME } from "./lib/githubInstallCookie";
import { getGithubConnectionStatus } from "./lib/githubConnectionStatus";

/**
 * Server Component so both the showcase PR (see
 * components/landing/ShowcasePr.tsx) and the GitHub connection status (see
 * components/landing/GithubConnectCta.tsx and components/GithubRepoSettings.tsx)
 * are ready before the page ever reaches the browser, instead of via
 * client-side useEffect fetches after mount — the previous version always
 * rendered stale/empty placeholder content first (the old example PR card,
 * and nothing at all for the connect CTA) and swapped in the real thing only
 * once those fetches resolved, a visible flash/delay whose duration tracked
 * network conditions. Run in parallel since they're independent. Costs no
 * extra GitHub API load: fetchShowcasePr's own cache is unchanged, and
 * getGithubConnectionStatus is the same two calls /api/github/repos already
 * made — this just makes them in-process instead of over an extra HTTP hop
 * to that route.
 */
export default async function Home() {
  const cookieStore = await cookies();
  const [pr, githubStatus] = await Promise.all([
    fetchShowcasePr(),
    getGithubConnectionStatus(cookieStore.get(GITHUB_INSTALL_COOKIE_NAME)?.value),
  ]);
  return <HomeClient initialShowcasePr={pr ? toPublicShowcasePr(pr) : null} initialGithubStatus={githubStatus} />;
}
