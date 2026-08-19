import type { Check, CheckInput, CrawlResult, Finding } from "@readiness/core";

const MAX_FINDINGS = 10;

interface GroupedConsoleError {
  message: string;
  source: "console" | "uncaught-exception";
  pageUrls: string[];
}

export const consoleErrorsCheck: Check = {
  id: "functional.console-errors",
  domain: "functional",
  title: "JavaScript console errors during page load",
  description: "Flags console.error() calls and uncaught exceptions captured while crawling the live site — a real signal something is silently broken, though third-party/embedded-script noise can occasionally trigger a false positive.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const errors = input.live.crawlResult.consoleErrors;
    if (errors.length === 0) return [];

    const grouped = groupByMessage(errors);
    grouped.sort((a, b) => {
      // Uncaught exceptions are a stronger signal than a logged
      // console.error (which is often an app deliberately reporting a
      // handled failure) — surface those first.
      if (a.source !== b.source) return a.source === "uncaught-exception" ? -1 : 1;
      return b.pageUrls.length - a.pageUrls.length;
    });

    const findings: Finding[] = grouped.slice(0, MAX_FINDINGS).map(toFinding);

    if (grouped.length > MAX_FINDINGS) {
      findings.push(rollupFinding(grouped.length - MAX_FINDINGS));
    }

    return findings;
  },
};

function groupByMessage(errors: CrawlResult["consoleErrors"]): GroupedConsoleError[] {
  const byMessage = new Map<string, GroupedConsoleError>();

  for (const e of errors) {
    const key = `${e.source}:${e.message}`;
    const existing = byMessage.get(key);
    if (existing) {
      if (!existing.pageUrls.includes(e.pageUrl)) existing.pageUrls.push(e.pageUrl);
      continue;
    }
    byMessage.set(key, { message: e.message, source: e.source, pageUrls: [e.pageUrl] });
  }

  return [...byMessage.values()];
}

function toFinding(g: GroupedConsoleError): Finding {
  const pageCount = g.pageUrls.length;
  const pageNote = pageCount > 1 ? ` (seen on ${pageCount} pages)` : "";
  const isUncaught = g.source === "uncaught-exception";
  return {
    id: `functional.console-errors:${g.source}:${g.message}`,
    checkId: "functional.console-errors",
    domain: "functional",
    title: isUncaught ? "uncaught JavaScript exception on page load" : "console error on page load",
    detail: `${isUncaught ? "An uncaught exception" : "A console.error() call"} was captured while loading ${g.pageUrls[0]}${pageNote}: ${g.message}`,
    severity: isUncaught ? 6 : 4,
    confidence: 0.6,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Investigate and fix the underlying error.",
      fixAvailable: false,
      guidance: "Open this page in a browser with devtools open to reproduce. Occasionally this is noise from a third-party/embedded script rather than the app's own code — check the error's source before spending time on it.",
    },
    locator: { url: g.pageUrls[0], urls: pageCount > 1 ? g.pageUrls : undefined },
  };
}

function rollupFinding(count: number): Finding {
  return {
    id: "functional.console-errors:rollup",
    checkId: "functional.console-errors",
    domain: "functional",
    title: `${count} more distinct console error(s)/exception(s)`,
    detail: `Beyond the ${MAX_FINDINGS} individual findings above, ${count} more distinct console error(s)/uncaught exception(s) were captured during the crawl. Not itemized individually to avoid an undifferentiated list.`,
    severity: 3,
    confidence: 0.6,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Review the remaining console errors/exceptions.",
      fixAvailable: false,
    },
  };
}
