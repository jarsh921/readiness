import { NextResponse } from "next/server";
import { fetchShowcasePr } from "../../lib/showcasePr";

/**
 * Public, unauthenticated, no request body — just proxies the real fix PR
 * shown on the landing page's hero section (see components/landing/ShowcasePr.tsx),
 * fetched fresh from GitHub's own API with Next's fetch cache doing the
 * actual rate-limiting (see fetchShowcasePr's own comment). The extra
 * s-maxage here lets Vercel's CDN serve most visitors without this route
 * even running, on top of that.
 */
export async function GET() {
  const pr = await fetchShowcasePr();
  return NextResponse.json(pr ?? null, { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } });
}
