import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { missingHttpsRedirectCheck } from "./missingHttpsRedirect.js";

function fakeLive(handler: (url: string, init?: RequestInit) => Promise<{ status: number; headers: Headers; body: string }>): LiveHandle {
  return {
    baseUrl: "https://example.com",
    fetchPage: handler,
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

describe("missingHttpsRedirectCheck", () => {
  it("finds nothing when http:// properly redirects to https://", async () => {
    const live = fakeLive(async (url) => {
      expect(url).toBe("http://example.com/");
      return { status: 301, headers: new Headers({ location: "https://example.com/" }), body: "" };
    });
    const findings = await missingHttpsRedirectCheck.run(baseInput(live));
    expect(findings).toEqual([]);
  });

  it("flags when http:// is served directly with a 200, no redirect at all", async () => {
    const live = fakeLive(async () => ({ status: 200, headers: new Headers(), body: "<html></html>" }));
    const findings = await missingHttpsRedirectCheck.run(baseInput(live));
    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toContain("served directly");
  });

  it("flags a redirect that doesn't actually lead to https://", async () => {
    const live = fakeLive(async () => ({ status: 301, headers: new Headers({ location: "http://example.com/other" }), body: "" }));
    const findings = await missingHttpsRedirectCheck.run(baseInput(live));
    expect(findings).toHaveLength(1);
  });

  it("flags a 3xx with no Location header at all", async () => {
    const live = fakeLive(async () => ({ status: 301, headers: new Headers(), body: "" }));
    const findings = await missingHttpsRedirectCheck.run(baseInput(live));
    expect(findings).toHaveLength(1);
  });

  it("finds nothing when plain HTTP isn't reachable at all (e.g. only listens on 443) — the ideal outcome, not a failure", async () => {
    const live = fakeLive(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    const findings = await missingHttpsRedirectCheck.run(baseInput(live));
    expect(findings).toEqual([]);
  });

  it("returns [] when there's no live target", async () => {
    const findings = await missingHttpsRedirectCheck.run({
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
