import type { Check, CheckInput, Finding, LiveHandle, RepoHandle } from "@readiness/core";

const PROBE_ORIGIN = "https://readiness-probe.invalid";
const FALLBACK_PATHS = ["/", "/api", "/api/health", "/api/status"];
const MUTATING_METHODS = ["POST", "PUT", "DELETE", "PATCH"];

export const corsMisconfigCheck: Check = {
  id: "security.cors-misconfig",
  domain: "security",
  title: "dangerous CORS configuration",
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

    for (const path of paths) {
      let response: Awaited<ReturnType<typeof input.live.fetchPage>>;
      try {
        response = await input.live.fetchPage(path, { headers: { Origin: PROBE_ORIGIN } });
      } catch {
        continue;
      }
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
        // A bare GET probe can't tell a public read-only resource from a
        // mutating backend endpoint that just happens to also allow GET —
        // ask directly via a real CORS preflight (OPTIONS + an
        // Access-Control-Request-Method header) whether the SAME wildcard
        // policy extends to POST/PUT/DELETE/PATCH. Never triggers real
        // server-side processing (that's the whole point of a preflight),
        // so this is safe to send even against an unknown third-party site.
        const allowsMutation = await probeAllowsMutatingMethod(input.live.fetchPage, path);

        findings.push(
          allowsMutation
            ? {
                id: `security.cors-misconfig-mutating:${path}`,
                checkId: "security.cors-misconfig",
                domain: "security",
                title: "wildcard CORS on an endpoint that accepts mutating requests",
                detail: `${path} sets Access-Control-Allow-Origin: * without credentials, AND a CORS preflight confirms it also allows cross-origin ${MUTATING_METHODS.join("/")} requests — any website's JavaScript can trigger a state-changing request here and read the response. Not dangerous the way credentialed reflection is (no session/cookie is exposed), but worth confirming this is meant to be a public write API, not an internal one that leaked its CORS policy.`,
                severity: 6,
                confidence: 0.65,
                applicability: 1,
                remediationTier: "yellow",
                remediation: {
                  summary: "Confirm this endpoint is meant to accept mutating requests from any website, or scope its CORS policy to GET/HEAD only.",
                  fixAvailable: false,
                  guidance:
                    "If this endpoint should only be called from your own frontend, replace the wildcard with an explicit origin allowlist — or, if it's meant to be public but read-only, restrict Access-Control-Allow-Methods to GET/HEAD.",
                },
                locator: { url: new URL(path, input.live.baseUrl).toString() },
              }
            : {
                id: `security.cors-misconfig-informational:${path}`,
                checkId: "security.cors-misconfig",
                domain: "security",
                title: "wildcard CORS origin (informational)",
                detail: `${path} sets Access-Control-Allow-Origin: * without credentials. A CORS preflight shows no mutating method (${MUTATING_METHODS.join("/")}) is allowed here, consistent with a public read-only resource — often fine, but confirm this endpoint isn't meant to be restricted.`,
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
              },
        );
      }
    }

    return findings;
  },
};

/**
 * Sends a real CORS preflight (OPTIONS + Access-Control-Request-Method) to
 * ask directly whether the same wildcard policy already confirmed via GET
 * also covers a mutating method — never triggers real server-side
 * processing, so this is safe against an unknown third-party site the same
 * way the GET probe above already is. Fails closed (assumes NOT mutating)
 * on any error, missing header, or ambiguous response — a missed "also
 * accepts mutations" upgrade is a worse outcome than a false one, and the
 * base wildcard finding still fires either way.
 */
async function probeAllowsMutatingMethod(fetchPage: LiveHandle["fetchPage"], path: string): Promise<boolean> {
  let response: Awaited<ReturnType<LiveHandle["fetchPage"]>>;
  try {
    response = await fetchPage(path, {
      method: "OPTIONS",
      headers: { Origin: PROBE_ORIGIN, "Access-Control-Request-Method": "POST" },
    });
  } catch {
    return false;
  }
  const allowedMethods = response.headers.get("access-control-allow-methods");
  if (!allowedMethods) return false;
  if (allowedMethods.trim() === "*") return true;

  const allowedSet = new Set(allowedMethods.split(",").map((m) => m.trim().toUpperCase()));
  return MUTATING_METHODS.some((method) => allowedSet.has(method));
}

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
