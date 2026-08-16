import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { insecureCookiesCheck } from "./insecureCookies.js";

function fakeLive(setCookieValues: string[]): LiveHandle {
  const headers = new Headers();
  for (const value of setCookieValues) headers.append("set-cookie", value);
  return {
    baseUrl: "https://example.com",
    async fetchPage() {
      return { status: 200, headers, body: "" };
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

describe("insecureCookiesCheck", () => {
  it("finds nothing when no cookies are set", async () => {
    const findings = await insecureCookiesCheck.run(baseInput(fakeLive([])));
    expect(findings).toEqual([]);
  });

  it("finds nothing when a cookie has Secure, HttpOnly, and SameSite", async () => {
    const findings = await insecureCookiesCheck.run(baseInput(fakeLive(["session=abc123; Path=/; Secure; HttpOnly; SameSite=Lax"])));
    expect(findings).toEqual([]);
  });

  it("flags a cookie missing all three flags, at the higher severity", async () => {
    const findings = await insecureCookiesCheck.run(baseInput(fakeLive(["session=abc123; Path=/"])));
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe('Cookie "session" missing Secure/HttpOnly/SameSite');
    expect(findings[0].severity).toBe(6);
  });

  it("flags a cookie missing only SameSite at the lower severity", async () => {
    const findings = await insecureCookiesCheck.run(baseInput(fakeLive(["session=abc123; Path=/; Secure; HttpOnly"])));
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe('Cookie "session" missing SameSite');
    expect(findings[0].severity).toBe(4);
  });

  it("reports one finding per problematic cookie when multiple are set", async () => {
    const findings = await insecureCookiesCheck.run(
      baseInput(fakeLive(["session=abc123; Path=/", "csrf=xyz789; Path=/; Secure; HttpOnly; SameSite=Strict"])),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("security.insecure-cookies:session");
  });

  it("returns no findings when there is no live target", async () => {
    const findings = await insecureCookiesCheck.run({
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
