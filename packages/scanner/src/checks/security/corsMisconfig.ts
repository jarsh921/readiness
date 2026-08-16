import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";

const PROBE_ORIGIN = "https://readiness-probe.invalid";
const FALLBACK_PATHS = ["/", "/api", "/api/health", "/api/status"];

export const corsMisconfigCheck: Check = {
  id: "security.cors-misconfig",
  domain: "security",
  title: "Dangerous CORS configuration",
  description:
    "Flags endpoints that reflect an arbitrary Origin AND allow credentials — a bare wildcard alone is often legitimate and is not flagged.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const paths = new Set<string>(FALLBACK_PATHS);
    for (const page of input.live.crawlResult.pages) {
      try {
        paths.add(new URL(page.url).pathname);
      } catch {
        // ignore malformed page urls
      }
    }
    if (input.repo) {
      for (const path of await deriveNextApiRoutePaths(input.repo)) paths.add(path);
    }

    const findings: Finding[] = [];

    // Diagnostic only — TEMPORARY, part of the same slow-site timing
    // investigation as crawler.ts's instrumentation.
    console.log(`[corsMisconfig] probing ${paths.size} path(s): ${[...paths].join(", ")}`);
    const checkStart = Date.now();

    for (const path of paths) {
      let response: Awaited<ReturnType<typeof input.live.fetchPage>>;
      const fetchStart = Date.now();
      try {
        response = await input.live.fetchPage(path, { headers: { Origin: PROBE_ORIGIN } });
      } catch {
        console.log(`[corsMisconfig] fetchPage(${path}) FAILED after ${Date.now() - fetchStart}ms`);
        continue;
      }
      console.log(`[corsMisconfig] fetchPage(${path}) took ${Date.now() - fetchStart}ms`);
      if (response.status >= 400) continue;

      const allowOrigin = response.headers.get("access-control-allow-origin");
      const allowCredentials = response.headers.get("access-control-allow-credentials");
      const allowsCredentials = allowCredentials?.toLowerCase() === "true";

      // Wildcard + credentials is actually invalid per the CORS spec (browsers
      // reject it), so the dangerous real-world case is origin REFLECTION + credentials.
      if (allowOrigin === PROBE_ORIGIN && allowsCredentials) {
        findings.push({
          id: `security.cors-misconfig:${path}`,
          checkId: "security.cors-misconfig",
          domain: "security",
          title: "CORS reflects arbitrary origin with credentials allowed",
          detail: `${path} reflected an unrecognized Origin header back verbatim while also setting Access-Control-Allow-Credentials: true. This lets any website read credentialed responses from this endpoint on behalf of a logged-in user.`,
          severity: 10,
          confidence: 0.9,
          applicability: 1,
          remediationTier: "red",
          remediation: {
            summary: "Restricts Access-Control-Allow-Origin to an explicit allowlist of trusted origins.",
            fixAvailable: false,
            guidance:
              "Replace origin reflection with a fixed allowlist check (only your own frontend domain(s)), and only set Allow-Credentials: true for those explicitly trusted origins.",
          },
          locator: { url: new URL(path, input.live.baseUrl).toString() },
        });
      } else if (allowOrigin === "*") {
        findings.push({
          id: `security.cors-misconfig-informational:${path}`,
          checkId: "security.cors-misconfig",
          domain: "security",
          title: "Wildcard CORS origin (informational)",
          detail: `${path} sets Access-Control-Allow-Origin: * without credentials. Often fine for public/read-only APIs, but confirm this endpoint isn't meant to be restricted.`,
          severity: 4,
          confidence: 0.6,
          applicability: 1,
          remediationTier: "yellow",
          remediation: {
            summary: "Confirm this endpoint is intended to be publicly readable by any website.",
            fixAvailable: false,
            guidance: "If this endpoint should only be called from your own frontend, replace the wildcard with an explicit origin allowlist.",
          },
          locator: { url: new URL(path, input.live.baseUrl).toString() },
        });
      }
    }

    // Diagnostic only — TEMPORARY, see the matching comment above.
    console.log(`[corsMisconfig] total probing time ${Date.now() - checkStart}ms`);

    return findings;
  },
};

/** Exported for direct unit testing — pure and repo-only, no need to also stand up a fake `live` to exercise it. */
export async function deriveNextApiRoutePaths(repo: RepoHandle): Promise<string[]> {
  // "**/" prefixed so this still finds routes when someone zips/selects a
  // whole monorepo instead of the specific app directory (e.g.
  // apps/web/app/api/foo/route.ts) — the app itself doesn't have to sit at
  // the scanned root.
  const routeFiles = await repo.glob(["**/app/**/route.ts", "**/app/**/route.js", "**/app/**/route.tsx"]);
  return routeFiles.map((file) => {
    // Strip everything through the LAST "app/" segment, not just a leading
    // one — for "apps/web/app/api/foo/route.ts" that's "apps/web/app/",
    // leaving "api/foo/route.ts", so the derived URL path is the real
    // "/api/foo" and not the nonsensical "/apps/web/app/api/foo".
    const withoutApp = file.replace(/^(?:.*\/)?app\//, "").replace(/\/route\.(ts|js|tsx)$/, "");
    return `/${withoutApp}`;
  });
}
