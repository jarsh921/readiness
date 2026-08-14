import type { Check, CheckInput, Finding } from "@readiness/core";

export const brokenLinksCheck: Check = {
  id: "functional.broken-links",
  domain: "functional",
  title: "Broken internal link",
  description: "Same-origin crawl flags internal links that resolve to a 4xx/5xx or fail to load.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    return input.live.crawlResult.brokenLinks.map((link): Finding => ({
      id: `functional.broken-links:${link.fromUrl}->${link.toUrl}`,
      checkId: "functional.broken-links",
      domain: "functional",
      title: "Broken internal link",
      detail: `${link.fromUrl} links to ${link.toUrl}, which returned ${link.status === 0 ? "no response (timeout/connection error)" : `HTTP ${link.status}`}.`,
      severity: 4,
      confidence: 0.9,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Fixes or removes the broken link.",
        fixAvailable: false,
        guidance: "Update the link target, or remove the link/route if it's no longer meant to exist.",
      },
      locator: { url: link.toUrl },
    }));
  },
};
