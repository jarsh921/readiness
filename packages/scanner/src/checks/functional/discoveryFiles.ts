import type { Check, CheckInput, Finding } from "@readiness/core";

interface DiscoveryFile {
  path: string;
  label: string;
  severity: Finding["severity"];
  detail: string;
  guidance: string;
}

const DISCOVERY_FILES: DiscoveryFile[] = [
  {
    path: "/robots.txt",
    label: "robots.txt",
    severity: 4,
    detail: "No robots.txt found at the site root. Search engine crawlers use it to know what they're allowed to index — most sites have at least a minimal one, even if it just allows everything.",
    guidance: 'Add a robots.txt at the site root — even a minimal `User-agent: *\\nAllow: /\\nSitemap: https://your-domain/sitemap.xml` is enough to stop crawlers from guessing.',
  },
  {
    path: "/sitemap.xml",
    label: "sitemap.xml",
    severity: 3,
    detail: "No sitemap.xml found at the site root. It helps search engines discover and prioritize your pages, especially ones with no inbound links from elsewhere on the site.",
    guidance: "Generate a sitemap.xml listing your real, indexable pages (most frameworks have a plugin/built-in route for this — e.g. Next.js's app/sitemap.ts) and reference it from robots.txt.",
  },
  {
    path: "/llms.txt",
    label: "llms.txt",
    severity: 2,
    detail: "No llms.txt found at the site root. It's a newer, still-optional convention for giving AI assistants/crawlers a concise, structured summary of the site — worth considering, not yet something most sites are expected to have.",
    guidance: "If you want AI tools to describe your site accurately, add a plain-Markdown llms.txt at the site root summarizing what it is and linking to its key pages.",
  },
];

export const discoveryFilesCheck: Check = {
  id: "functional.missing-discovery-files",
  domain: "functional",
  title: "missing well-known discovery files",
  description: "Checks for robots.txt, sitemap.xml, and llms.txt at the site root — presence only, not content quality.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];
    const live = input.live;

    const findings: Finding[] = [];
    for (const file of DISCOVERY_FILES) {
      let present: boolean;
      try {
        // redirect: "manual" (overrides fetchPage's own default
        // redirect: "follow") — a real robots.txt/sitemap.xml/llms.txt is
        // served directly, never via a redirect. Following redirects here
        // was a real false-negative found live: a site whose catch-all
        // route redirects any unrecognized path to a real, 200-returning
        // /login page made every one of these three files look "present"
        // when none of them actually exist.
        const response = await live.fetchPage(file.path, { redirect: "manual" });
        present = response.status === 200;
      } catch {
        present = false;
      }
      if (present) continue;

      findings.push({
        id: `functional.missing-discovery-files:${file.path}`,
        checkId: "functional.missing-discovery-files",
        domain: "functional",
        title: `missing ${file.label}`,
        detail: file.detail,
        severity: file.severity,
        confidence: 0.85,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: `Adds a ${file.label} at the site root.`,
          fixAvailable: false,
          guidance: file.guidance,
        },
        locator: { url: new URL(file.path, live.baseUrl).toString() },
      });
    }

    return findings;
  },
};
