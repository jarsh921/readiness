import type { Check, CheckInput, Finding, Severity } from "@readiness/core";
import { SECURITY_HEADER_ENTRIES } from "../../fix/securityHeaderEntries.js";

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

// Concrete, copy-pasteable snippets for the case where no in-repo config
// file gives us anything to auto-fix (plain nginx/Apache/VPS hosting) —
// built from the same SECURITY_HEADER_ENTRIES list the real auto-fixes use,
// so the manual guidance and the automated fixes never drift apart.
const NGINX_SNIPPET = SECURITY_HEADER_ENTRIES.map((h) => `add_header ${h.key} "${h.value}" always;`).join("\n");
const APACHE_SNIPPET = SECURITY_HEADER_ENTRIES.map((h) => `Header always set ${h.key} "${h.value}"`).join("\n");
const GENERIC_GUIDANCE = `Set these directly wherever your app is served from. For nginx, inside your server block:\n${NGINX_SNIPPET}\n\nFor Apache, inside your VirtualHost or .htaccess:\n${APACHE_SNIPPET}\n\nOr add them via your CDN's edge headers config or your web framework's own response-header middleware.`;

export const missingHeadersCheck: Check = {
  id: "security.missing-headers",
  domain: "security",
  title: "missing recommended security headers",
  description: "Checks the live response for CSP, HSTS, X-Frame-Options, Permissions-Policy, and related headers.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const home = await input.live.fetchPage("/");
    const missing = RECOMMENDED_HEADERS.filter((h) => !home.headers.has(h.name));
    if (missing.length === 0) return [];

    const severity = missing.reduce((max, h) => (h.severity > max ? h.severity : max), missing[0].severity);

    // The scaffold fix (addSecurityHeaders.ts) only knows how to edit an
    // already-present next.config.js, netlify.toml/_headers, or
    // vercel.json — claiming green/auto-fix beyond what it can actually
    // deliver was misleading. Found live: a Vite + React SPA served by
    // nginx got told to run --fix to edit a next.config.js that was never
    // going to exist for that stack. Detection order mirrors the fix
    // orchestrator's own try-order (Next.js, then Netlify, then Vercel);
    // repo-based detection only runs when a repo was actually provided.
    const isNext = input.ctx.passiveSignals.detectedFramework === "next";
    const hasNetlifyConfig = !isNext && (await input.repo?.readFile("netlify.toml")) !== undefined;
    const hasVercelConfig = !isNext && !hasNetlifyConfig && (await input.repo?.readFile("vercel.json")) !== undefined;

    const remediation = isNext
      ? {
          summary: "Adds the missing security headers via your framework's headers() config.",
          fixAvailable: true,
          guidance: "Run with --fix --repo <path> to add a headers() export to next.config.js.",
        }
      : hasNetlifyConfig
        ? {
            summary: "Adds the missing security headers via a Netlify _headers file.",
            fixAvailable: true,
            guidance: "Run with --fix --repo <path> to write a _headers file (also honored by Cloudflare Pages).",
          }
        : hasVercelConfig
          ? {
              summary: "Adds the missing security headers via vercel.json's headers config.",
              fixAvailable: true,
              guidance: "Run with --fix --repo <path> to add a headers rule to vercel.json.",
            }
          : {
              summary: "Add the missing security headers at your server, reverse proxy, or CDN.",
              fixAvailable: false,
              guidance: GENERIC_GUIDANCE,
            };

    return [
      {
        id: "security.missing-headers:/",
        checkId: "security.missing-headers",
        domain: "security",
        title: "missing recommended security headers",
        detail: `The response is missing: ${missing.map((h) => h.label).join(", ")}.`,
        severity,
        confidence: 0.9,
        applicability: 1,
        remediationTier: remediation.fixAvailable ? "green" : "yellow",
        remediation,
        locator: { url: input.live.baseUrl },
      },
    ];
  },
};
