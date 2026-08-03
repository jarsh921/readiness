import type { Check, CheckInput, Finding } from "@readiness/core";
import { stripCStyleComments } from "../../util/stripComments.js";

const APP_ROUTER_GLOBS = ["app/api/**/route.ts", "app/api/**/route.js"];
// Pages Router API routes commonly handle multiple HTTP methods through a
// single default export branching on req.method, so every file under
// pages/api/ is treated as a mutating candidate rather than trying to
// detect a specific method export (unlike the App Router check below).
const PAGES_ROUTER_GLOBS = ["pages/api/**/*.ts", "pages/api/**/*.js"];

const MUTATING_EXPORT = /export\s+(async\s+)?function\s+(POST|PUT|DELETE|PATCH)\b/;
const RATE_LIMIT_MARKER = /rate-limiter-flexible|express-rate-limit|@upstash\/ratelimit|@vercel\/firewall|ratelimit|rateLimit/i;

export const missingRateLimitCheck: Check = {
  id: "security.missing-rate-limit",
  domain: "security",
  title: "API route with no visible rate limiting",
  description:
    "Heuristic grep for mutating API route handlers (Next.js App/Pages Router) with no rate-limiting library or identifier found anywhere in the file. Can't see infrastructure/CDN-level rate limiting (e.g. a provider's own edge rate limit) — verify manually.",
  requires: ["repo"],
  applicableEcosystems: ["npm"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const findings: Finding[] = [];

    // Comments must be stripped before marker-matching — a comment merely
    // mentioning rate limiting (e.g. "// TODO: add rate limiting") would
    // otherwise read as it already being present.
    const appRouterFiles = await repo.glob(APP_ROUTER_GLOBS);
    for (const file of appRouterFiles) {
      const raw = await repo.readFile(file);
      if (!raw) continue;
      const content = stripCStyleComments(raw);
      if (!MUTATING_EXPORT.test(content)) continue;
      if (RATE_LIMIT_MARKER.test(content)) continue;
      findings.push(rateLimitFinding(file));
    }

    const pagesRouterFiles = await repo.glob(PAGES_ROUTER_GLOBS);
    for (const file of pagesRouterFiles) {
      const raw = await repo.readFile(file);
      if (!raw) continue;
      const content = stripCStyleComments(raw);
      if (RATE_LIMIT_MARKER.test(content)) continue;
      findings.push(rateLimitFinding(file));
    }

    return findings;
  },
};

function rateLimitFinding(file: string): Finding {
  return {
    id: `security.missing-rate-limit:${file}`,
    checkId: "security.missing-rate-limit",
    domain: "security",
    title: "API route with no visible rate limiting",
    detail: `${file} accepts a mutating request with no rate-limiting library or identifier found anywhere in the file. Without one, a single client can hit this endpoint as fast as it wants — this may already be handled at the infrastructure/CDN level (e.g. Vercel's or Cloudflare's own edge rate limiting), which this heuristic can't see.`,
    severity: 3,
    confidence: 0.45,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Add rate limiting to this route.",
      fixAvailable: false,
      guidance:
        "A library like @upstash/ratelimit (works well with Vercel's edge/serverless functions) or express-rate-limit (for a traditional Node server) can bound requests per IP/user with a few lines.",
    },
    locator: { file },
  };
}
