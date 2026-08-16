import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { missingHeadersCheck } from "./missingHeaders.js";

function fakeLive(headers: Record<string, string>): LiveHandle {
  return {
    baseUrl: "https://example.com",
    async fetchPage() {
      return { status: 200, headers: new Headers(headers), body: "" };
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

const ALL_HEADERS = {
  "content-security-policy": "default-src 'self'",
  "strict-transport-security": "max-age=63072000",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=()",
};

describe("missingHeadersCheck", () => {
  it("finds nothing when every recommended header, including Permissions-Policy, is present", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive(ALL_HEADERS)));
    expect(findings).toEqual([]);
  });

  it("flags a missing Permissions-Policy header on its own", async () => {
    const { "permissions-policy": _omit, ...rest } = ALL_HEADERS;
    const findings = await missingHeadersCheck.run(baseInput(fakeLive(rest)));
    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toContain("Permissions-Policy");
  });

  it("lists every missing header together when several are absent", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({})));
    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toContain("Content-Security-Policy");
    expect(findings[0].detail).toContain("Permissions-Policy");
  });
});
