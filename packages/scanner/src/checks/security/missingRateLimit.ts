import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";
import { stripCStyleComments, stripPythonComments } from "../../util/stripComments.js";

const APP_ROUTER_GLOBS = ["app/api/**/route.ts", "app/api/**/route.js"];
// Pages Router API routes commonly handle multiple HTTP methods through a
// single default export branching on req.method, so every file under
// pages/api/ is treated as a mutating candidate rather than trying to
// detect a specific method export (unlike the App Router check below).
const PAGES_ROUTER_GLOBS = ["pages/api/**/*.ts", "pages/api/**/*.js"];

const MUTATING_EXPORT = /export\s+(async\s+)?function\s+(POST|PUT|DELETE|PATCH)\b/;
const RATE_LIMIT_MARKER = /rate-limiter-flexible|express-rate-limit|@upstash\/ratelimit|@vercel\/firewall|ratelimit|rateLimit/i;

// A route that verifies a webhook's cryptographic signature (Stripe's
// constructEvent, GitHub's HMAC-SHA256 signature header, svix, or a
// hand-rolled createHmac/timingSafeEqual check) already rejects any request
// it didn't come from the real provider before doing anything else —
// unlike a plain mutating endpoint, an attacker without the shared secret
// can't get past the first line of the handler, so traditional per-IP rate
// limiting adds little here and risks rejecting the provider's own bursty
// retry behavior instead. Confirmed live dogfooding this scanner against
// its own repo: api/billing/webhook (Stripe) and
// api/github/marketplace-webhook (GitHub) both flagged despite already
// being signature-verified — the real gap this check should be about
// (auth) was already closed, "no rate-limit library" just wasn't the right
// question for these two.
const WEBHOOK_SIGNATURE_MARKER = /constructEvent|verify\w*Signature|timingSafeEqual|createHmac|\bsvix\b|x-hub-signature|stripe-signature/i;

// benchmark/**, benchmarks/**: these commonly contain scripts that
// *generate* synthetic fixture repos by writing out route-decorator-shaped
// text as Python string literals (e.g. a benchmark harness scaffolding a
// fake FastAPI service to test against) — not real application code that
// will ever run as a live route. Confirmed live against a real repo
// (Perseus-Computing-LLC/perseus) whose benchmark/heavy/setup_mixed.py was
// false-positiving on exactly this: an `"@app.post('/predict')\n"` string
// being written into a synthetic acme-ml-serving fixture, not a decorator
// on any function in this file.
const PY_GLOBS = ["**/*.py", "!**/test_*.py", "!**/*_test.py", "!**/benchmark/**", "!**/benchmarks/**"];
// Covers FastAPI's @app.post(...)/@router.post(...), Flask's
// methods=["POST"] shape, and aiohttp's RouteTableDef convention
// (routes = web.RouteTableDef(); @routes.post(...)) in one pattern.
// Confirmed live against a real repo (scyto/ha-bluetooth-audio-manager)
// whose aiohttp-based web API — 10+ real @routes.post/@routes.put
// endpoints controlling Bluetooth pairing/connection state, none
// rate-limited — was entirely invisible to this check before "routes" was
// added to the object-name alternation.
const MUTATING_ROUTE_PY = /@(?:app|router|routes)\.(post|put|delete|patch)\s*\(|methods\s*=\s*\[[^\]]*["'](?:POST|PUT|DELETE|PATCH)["']/i;
const RATE_LIMIT_MARKER_PY = /slowapi|flask[-_]limiter|django[-_]ratelimit|rate_limit|ratelimit|Limiter/i;

const JAVA_GLOBS = ["**/*.java", "**/*.kt", "!**/target/**", "!**/build/**"];
// Self-gating — these annotations only exist in Spring code, no separate
// "is this Spring" check needed the way missingExceptionHandlerJava.ts does.
const MUTATING_MAPPING_JAVA = /@(?:Post|Put|Delete|Patch)Mapping\s*\(|@RequestMapping\s*\([^)]*RequestMethod\.(POST|PUT|DELETE|PATCH)/;
const RATE_LIMIT_MARKER_JAVA = /bucket4j|resilience4j|RateLimiter|rateLimit/i;

export const missingRateLimitCheck: Check = {
  id: "security.missing-rate-limit",
  domain: "security",
  title: "API route with no visible rate limiting",
  description:
    "Heuristic grep for mutating API route handlers (Next.js App/Pages Router) with no rate-limiting library or identifier found anywhere in the file. Can't see infrastructure/CDN-level rate limiting (e.g. a provider's own edge rate limit) — verify manually.",
  requires: ["repo"],
  applicableEcosystems: ["npm", "pip", "maven", "gradle"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;
    const ecosystems = input.ctx.passiveSignals.detectedEcosystems;

    const findings: Finding[] = [];

    // Comments must be stripped before marker-matching — a comment merely
    // mentioning rate limiting (e.g. "// TODO: add rate limiting") would
    // otherwise read as it already being present.
    if (ecosystems.includes("npm")) {
      const appRouterFiles = await repo.glob(APP_ROUTER_GLOBS);
      for (const file of appRouterFiles) {
        const raw = await repo.readFile(file);
        if (!raw) continue;
        const content = stripCStyleComments(raw);
        if (!MUTATING_EXPORT.test(content)) continue;
        if (RATE_LIMIT_MARKER.test(content) || WEBHOOK_SIGNATURE_MARKER.test(content)) continue;
        findings.push(rateLimitFinding(file));
      }

      const pagesRouterFiles = await repo.glob(PAGES_ROUTER_GLOBS);
      for (const file of pagesRouterFiles) {
        const raw = await repo.readFile(file);
        if (!raw) continue;
        const content = stripCStyleComments(raw);
        if (RATE_LIMIT_MARKER.test(content) || WEBHOOK_SIGNATURE_MARKER.test(content)) continue;
        findings.push(rateLimitFinding(file));
      }
    }

    if (ecosystems.includes("pip")) {
      findings.push(...(await findRateLimitFindings(repo, PY_GLOBS, stripPythonComments, MUTATING_ROUTE_PY, RATE_LIMIT_MARKER_PY)));
    }

    if (ecosystems.includes("maven") || ecosystems.includes("gradle")) {
      findings.push(...(await findRateLimitFindings(repo, JAVA_GLOBS, stripCStyleComments, MUTATING_MAPPING_JAVA, RATE_LIMIT_MARKER_JAVA)));
    }

    return findings;
  },
};

async function findRateLimitFindings(
  repo: RepoHandle,
  globs: string[],
  stripComments: (source: string) => string,
  mutatingRoute: RegExp,
  rateLimitMarker: RegExp,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const files = await repo.glob(globs);
  for (const file of files) {
    const raw = await repo.readFile(file);
    if (!raw) continue;
    const content = stripComments(raw);
    if (!mutatingRoute.test(content)) continue;
    if (rateLimitMarker.test(content) || WEBHOOK_SIGNATURE_MARKER.test(content)) continue;
    findings.push(rateLimitFinding(file));
  }
  return findings;
}

function rateLimitFinding(file: string): Finding {
  return {
    id: `security.missing-rate-limit:${file}`,
    checkId: "security.missing-rate-limit",
    domain: "security",
    title: "API route with no visible rate limiting",
    detail: `${file} accepts a mutating request with no rate-limiting library or identifier found anywhere in the file. Without one, a single client can hit this endpoint as fast as it wants — this may already be handled at the infrastructure/CDN level (e.g. Vercel's or Cloudflare's own edge rate limiting), which this heuristic can't see.`,
    severity: 6,
    confidence: 0.45,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Adds rate limiting to this route.",
      fixAvailable: false,
      guidance:
        "A library like @upstash/ratelimit (works well with Vercel's edge/serverless functions) or express-rate-limit (for a traditional Node server) can bound requests per IP/user with a few lines.",
    },
    locator: { file },
  };
}
