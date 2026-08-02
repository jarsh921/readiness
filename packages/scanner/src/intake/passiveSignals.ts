import type { PassiveSignals, RepoHandle } from "@readiness/core";
import type { FetchedPage } from "../live/fetchPage.js";
import { detectEcosystems } from "../repo/detectEcosystems.js";

export interface PassiveSignalInput {
  repo?: RepoHandle;
  live?: { fetchPage(path: string): Promise<FetchedPage> };
}

export async function detectPassiveSignals(input: PassiveSignalInput): Promise<PassiveSignals> {
  const signals: PassiveSignals = { detectedEcosystems: [] };

  if (input.repo) {
    signals.detectedEcosystems = await detectEcosystems(input.repo.rootDir);

    const deps = allDependencyNames(input.repo.packageJson);
    if (deps.has("next")) signals.detectedFramework = "next";
    signals.hasSupabaseClient = deps.has("@supabase/supabase-js");
    signals.hasFirebaseClient = deps.has("firebase") || deps.has("firebase-admin");
    signals.hasStripeDep = deps.has("stripe") || deps.has("@stripe/stripe-js");
    signals.hasSentryDep =
      [...deps].some((name) => name.startsWith("@sentry/")) ||
      [...input.repo.pythonRequirements.keys()].some((name) => name === "sentry-sdk") ||
      [...input.repo.mavenAllCoordinates].some((coord) => coord.toLowerCase().includes("sentry"));
  }

  if (!signals.detectedFramework && input.live) {
    try {
      const home = await input.live.fetchPage("/");
      if (home.body.includes("__NEXT_DATA__") || home.body.includes("/_next/static/")) {
        signals.detectedFramework = "next";
      }
      if (signals.hasSentryDep === undefined) {
        signals.hasSentryDep = /sentry/i.test(home.body);
      }
    } catch {
      // live target unreachable during intake; live checks will surface this separately
    }
  }

  signals.detectedFramework ??= "unknown";
  return signals;
}

function allDependencyNames(packageJson: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object") {
      for (const name of Object.keys(deps as Record<string, unknown>)) names.add(name);
    }
  }
  return names;
}
