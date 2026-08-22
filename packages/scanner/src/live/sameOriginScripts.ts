import type { FetchedPage } from "./fetchPage.js";

const SCRIPT_SRC = /<script[^>]+src=["']([^"']+)["']/gi;

/**
 * Same-origin <script src> URLs referenced by a page's HTML — absolute,
 * protocol-relative, or path-relative, resolved against baseUrl and
 * filtered to the page's own origin. Cross-origin scripts (analytics,
 * ads, third-party widgets) are deliberately excluded: fetching arbitrary
 * external hosts is slow and, for every current caller, irrelevant to
 * whether THIS app's own bundle contains something.
 */
export function extractSameOriginScriptSrcs(html: string, baseUrl: string, max = 20): string[] {
  const origin = new URL(baseUrl).origin;
  const srcs: string[] = [];
  SCRIPT_SRC.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCRIPT_SRC.exec(html))) {
    try {
      const resolved = new URL(m[1], baseUrl);
      if (resolved.origin === origin) srcs.push(resolved.pathname + resolved.search);
    } catch {
      // ignore malformed script src
    }
    if (srcs.length >= max) break;
  }
  return srcs;
}

/**
 * Fetches each same-origin script referenced by `html`, skipping any that
 * still fail after one retry (one genuinely unreachable chunk shouldn't
 * abort checking the rest). Shared by any check that needs to look past
 * the raw HTML document into an app's actual bundled code — a
 * client-side-only signal (an SDK's init call, a hardcoded secret, a DSN)
 * never appears in the initial HTML of a bundled SPA/SSR app (Next.js,
 * Vite, CRA, etc.); it's compiled into a separately-loaded JS chunk
 * instead. Confirmed live against theslopstopper.com's own production
 * build: Sentry.init()/its DSN only ever appear inside
 * /_next/static/chunks/683-*.js, never the homepage document itself.
 *
 * The one retry matters here specifically: found live, a transient
 * fetch failure on that same chunk (network blip, not a real 404 — the
 * URL is genuinely served) intermittently made a real Sentry setup read
 * as "no error monitoring" on roughly 1 in 5 scans of the same,
 * unchanged site. Silently treating "couldn't check" the same as
 * "checked, not present" is a false POSITIVE for a presence check like
 * this (the opposite of exposedSecrets' failure mode, where missing a
 * script just means possibly missing a secret) — worth a cheap retry
 * before giving up on a script.
 */
export async function fetchSameOriginScripts(
  html: string,
  baseUrl: string,
  fetchPage: (path: string) => Promise<FetchedPage>,
  max = 20,
): Promise<Array<{ src: string; body: string }>> {
  const scripts: Array<{ src: string; body: string }> = [];
  for (const src of extractSameOriginScriptSrcs(html, baseUrl, max)) {
    const script = (await tryFetch(fetchPage, src)) ?? (await tryFetch(fetchPage, src));
    if (script) scripts.push({ src, body: script.body });
  }
  return scripts;
}

async function tryFetch(fetchPage: (path: string) => Promise<FetchedPage>, src: string): Promise<FetchedPage | undefined> {
  try {
    return await fetchPage(src);
  } catch {
    return undefined;
  }
}
