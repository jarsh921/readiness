import type { Check, CheckInput, Finding } from "@readiness/core";

const RECOMMENDED_HEADERS = [
  { name: "content-security-policy", label: "Content-Security-Policy" },
  { name: "strict-transport-security", label: "Strict-Transport-Security" },
  { name: "x-frame-options", label: "X-Frame-Options" },
  { name: "x-content-type-options", label: "X-Content-Type-Options" },
  { name: "referrer-policy", label: "Referrer-Policy" },
  { name: "permissions-policy", label: "Permissions-Policy" },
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

    return [
      {
        id: "security.missing-headers:/",
        checkId: "security.missing-headers",
        domain: "security",
        title: "Missing recommended security headers",
        detail: `The response is missing: ${missing.map((h) => h.label).join(", ")}.`,
        severity: 8,
        confidence: 0.9,
        applicability: 1,
        remediationTier: "green",
        remediation: {
          summary: "Adds the missing security headers via your framework's headers() config.",
          fixAvailable: true,
          guidance: "Run with --fix --repo <path> to add a headers() export to next.config.js.",
        },
        locator: { url: input.live.baseUrl },
      },
    ];
  },
};
