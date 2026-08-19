import type { Check, CheckInput, Finding, Severity } from "@readiness/core";

// Per-header severity, not one flat number for "at least one is missing" —
// these aren't equally impactful. CSP/X-Frame-Options guard against active
// exploitation (XSS injection, clickjacking); Permissions-Policy alone is
// defense-in-depth (restricts powerful browser APIs, isn't itself a
// vulnerability). Found live: a real scan of a site missing only
// Permissions-Policy got severity 8 — the same score as a site missing
// everything, including CSP — which read as a badly inflated/inaccurate
// severity to the person reading it. The finding's own severity is now the
// worst (max) of whichever headers are actually missing, so "only
// Permissions-Policy" and "everything" land very differently while the
// worst case (everything missing) still scores exactly what it did before.
const RECOMMENDED_HEADERS: Array<{ name: string; label: string; severity: Severity }> = [
  { name: "content-security-policy", label: "Content-Security-Policy", severity: 8 },
  { name: "x-frame-options", label: "X-Frame-Options", severity: 7 },
  { name: "strict-transport-security", label: "Strict-Transport-Security", severity: 6 },
  { name: "x-content-type-options", label: "X-Content-Type-Options", severity: 4 },
  { name: "referrer-policy", label: "Referrer-Policy", severity: 3 },
  { name: "permissions-policy", label: "Permissions-Policy", severity: 3 },
];

export const missingHeadersCheck: Check = {
  id: "security.missing-headers",
  domain: "security",
  title: "Missing recommended security headers",
  description: "Checks the live response for CSP, HSTS, X-Frame-Options, Permissions-Policy, and related headers.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const home = await input.live.fetchPage("/");
    const missing = RECOMMENDED_HEADERS.filter((h) => !home.headers.has(h.name));
    if (missing.length === 0) return [];

    const severity = missing.reduce((max, h) => (h.severity > max ? h.severity : max), missing[0].severity);

    // The scaffold fix (addSecurityHeaders.ts) only knows how to write
    // Next.js's next.config.js headers() export — claiming green/auto-fix
    // for every framework was misleading. Found live: a Vite + React SPA
    // served by nginx got told to run --fix to edit a next.config.js that
    // was never going to exist for that stack; the real fix already
    // detects this and skips harmlessly (no next.config.js found), but the
    // finding itself shouldn't claim a green auto-fix it can't deliver for
    // a framework it was never going to help.
    const isNext = input.ctx.passiveSignals.detectedFramework === "next";

    return [
      {
        id: "security.missing-headers:/",
        checkId: "security.missing-headers",
        domain: "security",
        title: "Missing recommended security headers",
        detail: `The response is missing: ${missing.map((h) => h.label).join(", ")}.`,
        severity,
        confidence: 0.9,
        applicability: 1,
        remediationTier: isNext ? "green" : "yellow",
        remediation: isNext
          ? {
              summary: "Adds the missing security headers via your framework's headers() config.",
              fixAvailable: true,
              guidance: "Run with --fix --repo <path> to add a headers() export to next.config.js.",
            }
          : {
              summary: "Add the missing security headers at your server, reverse proxy, or CDN.",
              fixAvailable: false,
              guidance:
                "Set these directly wherever your app is served from — e.g. an nginx server block, a CDN's edge headers config, or your web framework's own response-header middleware.",
            },
        locator: { url: input.live.baseUrl },
      },
    ];
  },
};
