import { describe, it, expect, vi } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { checkDnssecEnabled } from "../../dns/dnssec.js";

vi.mock("../../dns/dnssec.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../dns/dnssec.js")>();
  return { ...actual, checkDnssecEnabled: vi.fn() };
});

const checkDnssecEnabledMock = vi.mocked(checkDnssecEnabled);

const { dnssecCheck } = await import("./dnssec.js");

function fakeLive(baseUrl: string): LiveHandle {
  return {
    baseUrl,
    async fetchPage() {
      return { status: 200, headers: new Headers(), body: "" };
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

describe("dnssecCheck", () => {
  it("finds nothing when DNSSEC is enabled", async () => {
    checkDnssecEnabledMock.mockResolvedValue(true);

    const findings = await dnssecCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toEqual([]);
  });

  it("flags the domain when DNSSEC is not enabled", async () => {
    checkDnssecEnabledMock.mockResolvedValue(false);

    const findings = await dnssecCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("DNSSEC not enabled");
    expect(findings[0].severity).toBe(3);
  });

  it("strips a leading www. before checking, so the apex domain is checked instead of the www subdomain", async () => {
    checkDnssecEnabledMock.mockResolvedValue(true);

    await dnssecCheck.run(baseInput(fakeLive("https://www.example.com")));

    expect(checkDnssecEnabledMock).toHaveBeenCalledWith("example.com");
  });

  it("returns no findings when there is no live target", async () => {
    checkDnssecEnabledMock.mockClear();

    const findings = await dnssecCheck.run({
      ctx: {
        target: { hasRepo: false },
        intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
        passiveSignals: { detectedEcosystems: [] },
        flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
      },
    });

    expect(findings).toEqual([]);
    expect(checkDnssecEnabledMock).not.toHaveBeenCalled();
  });
});
