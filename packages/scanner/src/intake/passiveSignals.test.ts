import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { RepoHandle } from "@readiness/core";
import type { FetchedPage } from "../live/fetchPage.js";
import { detectPassiveSignals } from "./passiveSignals.js";

function fakePage(body: string): FetchedPage {
  return { status: 200, headers: new Headers(), body };
}

function fakeRepo(
  files: Record<string, string>,
  rootPackageJson: Record<string, unknown> = {},
  nugetAllCoordinates: Set<string> = new Set(),
  cargoAllCoordinates: Set<string> = new Set(),
): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter((f) => isMatch(f, patterns));
    },
    packageJson: rootPackageJson,
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    nugetDependencies: new Map(),
    nugetAllCoordinates,
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates,
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
  };
}

describe("detectPassiveSignals", () => {
  it("detects Supabase/Next from the root package.json for a normal single-app repo", async () => {
    const repo = fakeRepo(
      { "package.json": JSON.stringify({ dependencies: { next: "15.0.0", "@supabase/supabase-js": "2.0.0" } }) },
      { dependencies: { next: "15.0.0", "@supabase/supabase-js": "2.0.0" } },
    );
    const signals = await detectPassiveSignals({ repo });
    expect(signals.detectedFramework).toBe("next");
    expect(signals.hasSupabaseClient).toBe(true);
  });

  it("still detects Supabase/Next/Firebase/Stripe/Sentry when they only live in a nested monorepo package.json", async () => {
    const rootPackageJson = { name: "my-monorepo", devDependencies: { typescript: "5.0.0" } };
    const repo = fakeRepo(
      {
        "package.json": JSON.stringify(rootPackageJson),
        "apps/web/package.json": JSON.stringify({
          dependencies: {
            next: "15.0.0",
            "@supabase/supabase-js": "2.0.0",
            firebase: "10.0.0",
            stripe: "14.0.0",
            "@sentry/nextjs": "8.0.0",
          },
        }),
        "packages/shared/package.json": JSON.stringify({ dependencies: { lodash: "4.17.21" } }),
      },
      rootPackageJson,
    );

    const signals = await detectPassiveSignals({ repo });
    expect(signals.detectedFramework).toBe("next");
    expect(signals.hasSupabaseClient).toBe(true);
    expect(signals.hasFirebaseClient).toBe(true);
    expect(signals.hasStripeDep).toBe(true);
    expect(signals.hasSentryDep).toBe(true);
  });

  it("detects Sentry via a NuGet package reference (Sentry.AspNetCore)", async () => {
    const repo = fakeRepo({}, {}, new Set(["Sentry.AspNetCore"]));
    const signals = await detectPassiveSignals({ repo });
    expect(signals.hasSentryDep).toBe(true);
  });

  it("detects Sentry via a Cargo crate dependency", async () => {
    const repo = fakeRepo({}, {}, new Set(), new Set(["sentry"]));
    const signals = await detectPassiveSignals({ repo });
    expect(signals.hasSentryDep).toBe(true);
  });

  it("detects Sentry from a live page's CDN loader script when there's no repo at all", async () => {
    const signals = await detectPassiveSignals({
      live: { baseUrl: "https://example.com", fetchPage: async () => fakePage('<script src="https://js.sentry-cdn.com/abc123.min.js" crossorigin="anonymous"></script>') },
    });
    expect(signals.hasSentryDep).toBe(true);
  });

  it("detects Sentry from a live page's Sentry.init(...) call", async () => {
    const signals = await detectPassiveSignals({
      live: { baseUrl: "https://example.com", fetchPage: async () => fakePage('Sentry.init({dsn: "https://abc@o123.ingest.us.sentry.io/456"})') },
    });
    expect(signals.hasSentryDep).toBe(true);
  });

  it("detects Sentry inside a same-origin bundled JS chunk the homepage references, even though the homepage's own HTML has no Sentry signature at all — regression: found live against theslopstopper.com's own production build, a real Sentry setup whose Sentry.init()/DSN only ever appear inside /_next/static/chunks/*.js, never in the raw homepage document, which a URL-only scan used to miss entirely", async () => {
    const homepageHtml = '<html><body><script src="/_next/static/chunks/683-abc123.js"></script></body></html>';
    const signals = await detectPassiveSignals({
      live: {
        baseUrl: "https://example.com",
        fetchPage: async (path: string) => {
          if (path === "/") return fakePage(homepageHtml);
          if (path === "/_next/static/chunks/683-abc123.js") return fakePage('some.minified.code;t.exports=require("@sentry/nextjs")');
          throw new Error(`unexpected path: ${path}`);
        },
      },
    });
    expect(signals.hasSentryDep).toBe(true);
  });

  it("does not flag a site whose referenced scripts have no Sentry signature either", async () => {
    const homepageHtml = '<html><body><script src="/_next/static/chunks/main-abc123.js"></script></body></html>';
    const signals = await detectPassiveSignals({
      live: {
        baseUrl: "https://example.com",
        fetchPage: async (path: string) => {
          if (path === "/") return fakePage(homepageHtml);
          if (path === "/_next/static/chunks/main-abc123.js") return fakePage("some.other.minified.code;");
          throw new Error(`unexpected path: ${path}`);
        },
      },
    });
    expect(signals.hasSentryDep).toBe(false);
  });

  it("never fetches a cross-origin script while checking for a Sentry signature", async () => {
    const homepageHtml = '<html><body><script src="https://evil-tracker.example/analytics.js"></script></body></html>';
    const fetchedPaths: string[] = [];
    const signals = await detectPassiveSignals({
      live: {
        baseUrl: "https://example.com",
        fetchPage: async (path: string) => {
          fetchedPaths.push(path);
          return fakePage(homepageHtml);
        },
      },
    });
    expect(signals.hasSentryDep).toBe(false);
    expect(fetchedPaths).toEqual(["/"]);
  });

  it("does not flag a site that merely mentions the word/brand 'Sentry' with no real SDK signature — regression for a real false positive found live against sentrysafe.com", async () => {
    const signals = await detectPassiveSignals({
      live: {
        baseUrl: "https://example.com",
        fetchPage: async () =>
          fakePage(
            "<title>SentrySafe | Fire Safes & Security Safes</title><p>Sentry has been protecting families since 1930. Shop SentrySafe fire safes.</p>",
          ),
      },
    });
    expect(signals.hasSentryDep).toBe(false);
  });

  it("reports false, not undefined-as-truthy, when nothing anywhere uses these deps", async () => {
    const rootPackageJson = { name: "my-monorepo" };
    const repo = fakeRepo(
      { "package.json": JSON.stringify(rootPackageJson), "apps/web/package.json": JSON.stringify({ dependencies: { react: "19.0.0" } }) },
      rootPackageJson,
    );
    const signals = await detectPassiveSignals({ repo });
    expect(signals.hasSupabaseClient).toBe(false);
    expect(signals.hasFirebaseClient).toBe(false);
    expect(signals.hasStripeDep).toBe(false);
  });
});
