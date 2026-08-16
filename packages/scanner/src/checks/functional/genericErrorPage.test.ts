import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { genericErrorPageCheck } from "./genericErrorPage.js";

function fakeLive(status: number, body: string): LiveHandle {
  return {
    baseUrl: "https://example.com",
    async fetchPage() {
      return { status, headers: new Headers(), body };
    },
    crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
  };
}

function baseInput(live: LiveHandle, detectedFramework?: "next" | "unknown"): CheckInput {
  return {
    ctx: {
      target: { hasRepo: false },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: [], detectedFramework },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    live,
  };
}

const REAL_CUSTOM_404_BODY = `
  <html><body>
    <h1>Oops! We couldn't find that page.</h1>
    <p>The page you're looking for might have been moved or deleted. Here are some helpful links to get you back on track: home, support, contact us. We're sorry for the inconvenience and hope you find what you need.</p>
    <a href="/">Back to home</a>
  </body></html>
`;

describe("genericErrorPageCheck", () => {
  it("finds nothing when the 404 page is a real, substantial custom page", async () => {
    const findings = await genericErrorPageCheck.run(baseInput(fakeLive(404, REAL_CUSTOM_404_BODY)));
    expect(findings).toEqual([]);
  });

  it("flags a blank/tiny 404 response as a manual (yellow) finding when the framework isn't Next.js", async () => {
    const findings = await genericErrorPageCheck.run(baseInput(fakeLive(404, "Not Found")));
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("No custom 404 page");
    expect(findings[0].remediationTier).toBe("yellow");
    expect(findings[0].remediation.fixAvailable).toBe(false);
  });

  it("flags a blank/tiny 404 response as a fixable (green) finding for a Next.js project", async () => {
    const findings = await genericErrorPageCheck.run(baseInput(fakeLive(404, "Not Found"), "next"));
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("No custom 404 page (app/not-found.tsx)");
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].id).toBe("functional.generic-error-page:next");
  });

  it("flags Express's bare 'Cannot GET' default even if padded to be long", async () => {
    const findings = await genericErrorPageCheck.run(baseInput(fakeLive(404, "Cannot GET /__readiness-scan-404-check__\n".repeat(10))));
    expect(findings).toHaveLength(1);
  });

  it("does not judge a 200 response — likely an SPA catch-all rendering its own 404 UI", async () => {
    const findings = await genericErrorPageCheck.run(baseInput(fakeLive(200, "tiny")));
    expect(findings).toEqual([]);
  });

  it("does not judge a redirect response", async () => {
    const findings = await genericErrorPageCheck.run(baseInput(fakeLive(302, "")));
    expect(findings).toEqual([]);
  });

  it("treats a network error as nothing to report, without crashing the check", async () => {
    const live: LiveHandle = {
      baseUrl: "https://example.com",
      async fetchPage() {
        throw new Error("network error");
      },
      crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
    };
    const findings = await genericErrorPageCheck.run(baseInput(live));
    expect(findings).toEqual([]);
  });

  it("returns no findings when there is no live target", async () => {
    const findings = await genericErrorPageCheck.run({
      ctx: {
        target: { hasRepo: false },
        intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
        passiveSignals: { detectedEcosystems: [] },
        flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
      },
    });
    expect(findings).toEqual([]);
  });
});
