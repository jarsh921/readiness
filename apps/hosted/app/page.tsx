import { HomeClient } from "./components/HomeClient";
import { fetchShowcasePr, toPublicShowcasePr } from "./lib/showcasePr";

/**
 * Server Component so the showcase PR (see components/landing/ShowcasePr.tsx)
 * is fetched before the page ever reaches the browser, instead of via a
 * client-side useEffect fetch after mount — the previous version always
 * rendered the old static example card first and swapped to the real one
 * only once that fetch resolved, a visible flash whose duration tracked
 * network/cache conditions. fetchShowcasePr's own `next: { revalidate: 3600 }`
 * fetch cache is unchanged, so this costs no extra GitHub API calls beyond
 * what the previous /api/showcase-pr route already made.
 */
export default async function Home() {
  const pr = await fetchShowcasePr();
  return <HomeClient initialShowcasePr={pr ? toPublicShowcasePr(pr) : null} />;
}
