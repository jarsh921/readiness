import type { Check, CheckInput, Finding } from "@readiness/core";

/**
 * Checks whether a plain-HTTP request to the target actually gets upgraded
 * to HTTPS, rather than serving content (or even just existing) over
 * cleartext. Reuses fetchPage — the WHATWG URL constructor ignores its
 * "base" argument once the first argument is already an absolute URL, so
 * passing the full http:// variant as the "path" argument correctly
 * overrides the scheme instead of resolving against the https:// baseUrl.
 * `redirect: "manual"` overrides fetchPage's own default
 * `redirect: "follow"` (later properties win in the object spread) so the
 * 3xx itself — not wherever it ultimately leads — is what gets inspected.
 */
export const missingHttpsRedirectCheck: Check = {
  id: "security.missing-https-redirect",
  domain: "security",
  title: "HTTP does not redirect to HTTPS",
  description: "Checks whether a plain-HTTP request to the target is upgraded to HTTPS via a redirect, rather than served in cleartext.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    let host: string;
    try {
      host = new URL(input.live.baseUrl).host;
    } catch {
      return [];
    }
    const httpUrl = `http://${host}/`;

    let response: Awaited<ReturnType<typeof input.live.fetchPage>>;
    try {
      response = await input.live.fetchPage(httpUrl, { redirect: "manual" });
    } catch {
      // Plain HTTP isn't even reachable (connection refused/timeout,
      // e.g. the host only listens on 443) — no cleartext surface exists
      // at all, which is the ideal outcome, not a failure to flag.
      return [];
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location && new URL(location, httpUrl).protocol === "https:") return []; // properly upgraded
    }

    return [
      {
        id: "security.missing-https-redirect:/",
        checkId: "security.missing-https-redirect",
        domain: "security",
        title: "HTTP does not redirect to HTTPS",
        detail:
          response.status >= 200 && response.status < 300
            ? `A plain HTTP request to ${httpUrl} was served directly (status ${response.status}) instead of being redirected to HTTPS. Visitors who type or follow an http:// link get an unencrypted connection with no automatic upgrade.`
            : `A plain HTTP request to ${httpUrl} returned status ${response.status} without redirecting to an https:// URL.`,
        severity: 7,
        confidence: 0.85,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Redirects all plain-HTTP requests to HTTPS.",
          fixAvailable: false,
          guidance:
            "Add an HTTP→HTTPS redirect at whatever sits in front of the app (load balancer, reverse proxy, or the hosting platform's own settings — most platforms, including Vercel, do this automatically unless it's been explicitly disabled).",
        },
        locator: { url: httpUrl },
      },
    ];
  },
};
