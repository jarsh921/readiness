import type { Check, CheckInput, Finding } from "@readiness/core";

const PROBE_PATH = "/__readiness-scan-404-check__";

// Literal strings specific enough to individual frameworks' default error
// pages that they're very unlikely to coincidentally appear in real,
// custom-designed copy — Express's bare "Cannot GET /x", Vercel's raw
// platform-level edge error, and Next.js's stock not-found copy.
const GENERIC_MARKERS = ["cannot get", "cannot post", "404: not_found", "this page could not be found."];

const MIN_CUSTOM_PAGE_LENGTH = 200;

export const genericErrorPageCheck: Check = {
  id: "functional.generic-error-page",
  domain: "functional",
  title: "No custom 404 page",
  description: "Requests a deliberately nonexistent path and checks whether the response looks like a real, branded error page rather than a blank/generic framework default.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    let response: Awaited<ReturnType<typeof input.live.fetchPage>>;
    try {
      response = await input.live.fetchPage(PROBE_PATH);
    } catch {
      return [];
    }

    // Only judge the 404 case — a 200 (common for an SPA catch-all that
    // renders its own client-side 404 UI) or a 3xx can't be judged safely
    // from a raw HTTP response without risking a false positive.
    if (response.status !== 404) return [];

    const body = response.body.trim();
    const lowerBody = body.toLowerCase();
    const looksGeneric = body.length < MIN_CUSTOM_PAGE_LENGTH || GENERIC_MARKERS.some((marker) => lowerBody.includes(marker));
    if (!looksGeneric) return [];

    // detectedFramework can come from a live-only signal (no repo needed —
    // see intake/passiveSignals.ts's __NEXT_DATA__ fallback), but the actual
    // fix (scaffolding app/not-found.tsx) still needs a --repo target to
    // write to, same as every other green-tier finding here.
    const isNext = input.ctx.passiveSignals.detectedFramework === "next";
    const probeUrl = new URL(PROBE_PATH, input.live.baseUrl).toString();

    if (isNext) {
      return [
        {
          id: "functional.generic-error-page:next",
          checkId: "functional.generic-error-page",
          domain: "functional",
          title: "No custom 404 page (app/not-found.tsx)",
          detail: `Requesting a nonexistent path (${PROBE_PATH}) returned a blank or generic 404 page rather than a branded one. This looks like a Next.js App Router project with no app/not-found.tsx. Not a functional bug, but a rough edge visitors hit whenever they follow a stale or broken link.`,
          severity: 3,
          confidence: 0.6,
          applicability: 1,
          remediationTier: "green",
          remediation: {
            summary: "Adds a custom app/not-found.tsx page.",
            fixAvailable: true,
            guidance: "Run with --fix --repo <path> to scaffold a standard app/not-found.tsx.",
          },
          locator: { url: probeUrl },
        },
      ];
    }

    return [
      {
        id: "functional.generic-error-page:404",
        checkId: "functional.generic-error-page",
        domain: "functional",
        title: "No custom 404 page",
        detail: `Requesting a nonexistent path (${PROBE_PATH}) returned a blank or generic framework-default 404 page rather than a branded one. Not a functional bug, but a rough edge visitors hit whenever they follow a stale or broken link.`,
        severity: 3,
        confidence: 0.6,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Add a custom 404 page matching the site's design.",
          fixAvailable: false,
          guidance: "Most frameworks have a dedicated convention for this (e.g. Next.js's app/not-found.tsx) — a short page with a link back home is enough.",
        },
        locator: { url: probeUrl },
      },
    ];
  },
};
