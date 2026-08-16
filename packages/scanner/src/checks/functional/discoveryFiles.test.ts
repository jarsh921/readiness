import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { discoveryFilesCheck } from "./discoveryFiles.js";

function fakeLive(present: Set<string>): LiveHandle {
  return {
    baseUrl: "https://example.com",
    async fetchPage(path: string) {
      return present.has(path) ? { status: 200, headers: new Headers(), body: "present" } : { status: 404, headers: new Headers(), body: "" };
    },
    crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
  };
}

function baseInput(live: LiveHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: false },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: [] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    live,
  };
}

describe("discoveryFilesCheck", () => {
  it("finds nothing when robots.txt, sitemap.xml, and llms.txt all exist", async () => {
    const findings = await discoveryFilesCheck.run(baseInput(fakeLive(new Set(["/robots.txt", "/sitemap.xml", "/llms.txt"]))));
    expect(findings).toEqual([]);
  });

  it("flags only robots.txt when it's the only one missing", async () => {
    const findings = await discoveryFilesCheck.run(baseInput(fakeLive(new Set(["/sitemap.xml", "/llms.txt"]))));
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("Missing robots.txt");
    expect(findings[0].severity).toBe(4);
  });

  it("flags all three, with llms.txt at the lowest severity, when none exist", async () => {
    const findings = await discoveryFilesCheck.run(baseInput(fakeLive(new Set())));
    expect(findings).toHaveLength(3);
    const byLabel = Object.fromEntries(findings.map((f) => [f.title, f]));
    expect(byLabel["Missing robots.txt"].severity).toBe(4);
    expect(byLabel["Missing sitemap.xml"].severity).toBe(3);
    expect(byLabel["Missing llms.txt"].severity).toBe(2);
  });

  it("treats a network error fetching a file the same as a missing one, without crashing the check", async () => {
    const live: LiveHandle = {
      baseUrl: "https://example.com",
      async fetchPage() {
        throw new Error("network error");
      },
      crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
    };
    const findings = await discoveryFilesCheck.run(baseInput(live));
    expect(findings).toHaveLength(3);
  });

  it("does not treat a non-200 status (e.g. a 200-looking SPA catch-all) as present — only a real 200 counts", async () => {
    const live: LiveHandle = {
      baseUrl: "https://example.com",
      async fetchPage() {
        return { status: 404, headers: new Headers(), body: "" };
      },
      crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
    };
    const findings = await discoveryFilesCheck.run(baseInput(live));
    expect(findings).toHaveLength(3);
  });

  it("does not treat a redirect to a real 200 page (e.g. a catch-all auth redirect to /login) as the file being present — regression for a real false negative found live against falbor.xyz", async () => {
    const live: LiveHandle = {
      baseUrl: "https://example.com",
      async fetchPage(_path: string, init?: RequestInit) {
        // fetchPage is called with redirect: "manual" by this check —
        // simulate that faithfully: a real fetch with redirect:"manual"
        // returns the 3xx itself, never auto-follows to /login's 200.
        expect(init?.redirect).toBe("manual");
        return { status: 307, headers: new Headers({ location: "https://example.com/login" }), body: "" };
      },
      crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
    };
    const findings = await discoveryFilesCheck.run(baseInput(live));
    expect(findings).toHaveLength(3);
  });
});
