import type { Check, CheckInput, Finding } from "@readiness/core";
import { stripCStyleComments } from "../../util/stripComments.js";

const APP_ROUTER_GLOBS = ["app/api/**/route.ts", "app/api/**/route.js"];
const PAGES_ROUTER_GLOBS = ["pages/api/**/*.ts", "pages/api/**/*.js"];
const MIDDLEWARE_FILE = "middleware.ts";

const MUTATING_EXPORT = /export\s+(async\s+)?function\s+(POST|PUT|DELETE|PATCH)\b/;
// Deliberately narrow: only routes that read a session cookie for auth are
// candidates. JSON-only/bearer-token APIs (the majority of modern apps) are
// largely CSRF-immune since CSRF specifically exploits the browser
// auto-attaching cookies — flagging those would be exactly the
// undifferentiated noise this project avoids elsewhere.
const SESSION_COOKIE_AUTH = /cookies\(\)|req\.cookies|getServerSession|next-auth/i;
const CSRF_MARKER = /csrf|csrfToken|sameSite|next-csrf|csrf-csrf|edge-csrf/i;

export const missingCsrfProtectionCheck: Check = {
  id: "security.missing-csrf-protection",
  domain: "security",
  title: "Session-cookie-authenticated route with no visible CSRF protection",
  description:
    "Heuristic: only flags a mutating route that reads a session cookie for auth (rather than a bearer token) AND has no CSRF marker anywhere in the file or a root middleware.ts. Deliberately narrow — JSON-only/bearer-token APIs are largely CSRF-immune and are not flagged.",
  requires: ["repo"],
  applicableEcosystems: ["npm"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    // Comments must be stripped before marker-matching — a "// TODO: add
    // CSRF protection here" note would otherwise read as protection present,
    // the exact false-negative stripCStyleComments exists to prevent.
    const rawMiddleware = await repo.readFile(MIDDLEWARE_FILE);
    const middlewareContent = rawMiddleware ? stripCStyleComments(rawMiddleware) : "";
    const findings: Finding[] = [];

    const appRouterFiles = await repo.glob(APP_ROUTER_GLOBS);
    for (const file of appRouterFiles) {
      const raw = await repo.readFile(file);
      if (!raw) continue;
      const content = stripCStyleComments(raw);
      if (!MUTATING_EXPORT.test(content)) continue;
      if (!isCandidate(content, middlewareContent)) continue;
      findings.push(csrfFinding(file));
    }

    const pagesRouterFiles = await repo.glob(PAGES_ROUTER_GLOBS);
    for (const file of pagesRouterFiles) {
      const raw = await repo.readFile(file);
      if (!raw) continue;
      const content = stripCStyleComments(raw);
      if (!isCandidate(content, middlewareContent)) continue;
      findings.push(csrfFinding(file));
    }

    return findings;
  },
};

function isCandidate(content: string, middlewareContent: string): boolean {
  if (!SESSION_COOKIE_AUTH.test(content)) return false;
  if (CSRF_MARKER.test(content) || CSRF_MARKER.test(middlewareContent)) return false;
  return true;
}

function csrfFinding(file: string): Finding {
  return {
    id: `security.missing-csrf-protection:${file}`,
    checkId: "security.missing-csrf-protection",
    domain: "security",
    title: "Session-cookie-authenticated route with no visible CSRF protection",
    detail: `${file} authenticates via a session cookie but has no CSRF marker anywhere in the file or a root middleware.ts. If this endpoint only accepts JSON via an explicit Authorization header rather than an auto-attached session cookie, this is likely a false positive — CSRF specifically targets cookie-authenticated requests.`,
    severity: 3,
    confidence: 0.4,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Add CSRF protection to this route, or confirm SameSite cookie settings already cover it.",
      fixAvailable: false,
      guidance:
        'Set the session cookie\'s SameSite attribute to "lax" or "strict" (blocks most cross-site submissions), or add an explicit CSRF token check (e.g. via edge-csrf or csrf-csrf) for stronger protection.',
    },
    locator: { file },
  };
}
