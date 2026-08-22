import type { PassiveSignals, RepoHandle } from "@readiness/core";
import type { FetchedPage } from "../live/fetchPage.js";
import { detectEcosystems } from "../repo/detectEcosystems.js";
import { allDependencyNames } from "../repo/allDependencyNames.js";

// Requires an actual SDK-loading signature, not just the bare word "sentry"
// — sentry-cdn.com (the browser loader script's CDN domain), an
// ingest.<region>.sentry.io DSN endpoint, a literal Sentry.init(...) call,
// or the @sentry/ npm scope (Sentry's own SDKs embed their package name as
// client_sdk metadata in every event, so it's present in any real bundle
// regardless of build tool). A bare substring match incorrectly treats any
// site merely mentioning the word/brand "Sentry" as having error monitoring
// configured. Confirmed live against sentrysafe.com (a safe/lockbox
// manufacturer, nothing to do with error monitoring) — 42 case-insensitive
// matches for "sentry" on its homepage from brand name alone, zero real SDK
// signatures — which would have wrongly suppressed the no-error-monitoring
// finding under the old bare-substring check.
const SENTRY_SDK_SIGNATURE = /sentry-cdn\.com|ingest\.(?:[a-z]{2}\.)?sentry\.io|Sentry\.init\s*\(|@sentry\//i;

// Same-origin <script src="/..."> references from the homepage — the ones
// a bundler (Next.js's /_next/static/chunks/*.js, Vite's /assets/*.js,
// etc.) actually ships the app's own code through. Third-party/cross-origin
// scripts (analytics, ads) are deliberately excluded: fetching arbitrary
// external hosts during passive-signal collection is slow and unrelated to
// whether THIS app has Sentry wired up.
const SAME_ORIGIN_SCRIPT_SRC = /<script[^>]+src=["'](\/[^"']+\.js)["']/gi;
const MAX_SCRIPTS_TO_CHECK = 8;

export interface PassiveSignalInput {
  repo?: RepoHandle;
  live?: { fetchPage(path: string): Promise<FetchedPage> };
}

export async function detectPassiveSignals(input: PassiveSignalInput): Promise<PassiveSignals> {
  const signals: PassiveSignals = { detectedEcosystems: [] };

  if (input.repo) {
    signals.detectedEcosystems = await detectEcosystems(input.repo);

    const deps = await allDependencyNames(input.repo);
    if (deps.has("next")) signals.detectedFramework = "next";
    signals.hasSupabaseClient = deps.has("@supabase/supabase-js");
    signals.hasFirebaseClient = deps.has("firebase") || deps.has("firebase-admin");
    signals.hasStripeDep = deps.has("stripe") || deps.has("@stripe/stripe-js");
    signals.hasSentryDep =
      [...deps].some((name) => name.startsWith("@sentry/")) ||
      [...input.repo.pythonRequirements.keys()].some((name) => name === "sentry-sdk") ||
      [...input.repo.mavenAllCoordinates].some((coord) => coord.toLowerCase().includes("sentry")) ||
      [...input.repo.nugetAllCoordinates].some((name) => name.toLowerCase().includes("sentry")) ||
      [...input.repo.cargoAllCoordinates].some((name) => name.toLowerCase().includes("sentry")) ||
      [...input.repo.gradleAllCoordinates].some((coord) => coord.toLowerCase().includes("sentry")) ||
      [...input.repo.iosAllCoordinates].some((coord) => coord.toLowerCase().includes("sentry"));
  }

  if (!signals.detectedFramework && input.live) {
    try {
      const home = await input.live.fetchPage("/");
      if (home.body.includes("__NEXT_DATA__") || home.body.includes("/_next/static/")) {
        signals.detectedFramework = "next";
      }
      if (signals.hasSentryDep === undefined) {
        signals.hasSentryDep = SENTRY_SDK_SIGNATURE.test(home.body) || (await scriptsContainSentrySignature(home.body, input.live));
      }
    } catch {
      // live target unreachable during intake; live checks will surface this separately
    }
  }

  signals.detectedFramework ??= "unknown";
  return signals;
}

// Sentry's browser SDK never appears in the raw homepage document itself
// for a bundled SPA/SSR app (Next.js, Vite, CRA, etc.) — Sentry.init() and
// the DSN live inside a separately-loaded JS chunk, not inlined into the
// initial HTML. Checking only home.body (as this used to) meant a
// perfectly-real Sentry setup on any bundled app read as "no error
// monitoring" on a URL-only scan. Confirmed live against
// theslopstopper.com's own production build: zero Sentry markers in the
// homepage HTML, a real "@sentry/" match inside
// /_next/static/chunks/683-*.js, one of the scripts the homepage itself
// references.
async function scriptsContainSentrySignature(homeBody: string, live: { fetchPage(path: string): Promise<FetchedPage> }): Promise<boolean> {
  SAME_ORIGIN_SCRIPT_SRC.lastIndex = 0;
  const scriptPaths = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = SAME_ORIGIN_SCRIPT_SRC.exec(homeBody))) {
    scriptPaths.add(match[1]);
    if (scriptPaths.size >= MAX_SCRIPTS_TO_CHECK) break;
  }

  for (const path of scriptPaths) {
    try {
      const script = await live.fetchPage(path);
      if (SENTRY_SDK_SIGNATURE.test(script.body)) return true;
    } catch {
      // one unreachable/failed chunk fetch shouldn't abort checking the rest
    }
  }
  return false;
}
