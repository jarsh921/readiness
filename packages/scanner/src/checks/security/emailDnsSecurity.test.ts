import { describe, it, expect, vi } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { lookupDomainSecurityRecords } from "../../dns/emailSecurityRecords.js";

vi.mock("../../dns/emailSecurityRecords.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../dns/emailSecurityRecords.js")>();
  return { ...actual, lookupDomainSecurityRecords: vi.fn() };
});

const lookupDomainSecurityRecordsMock = vi.mocked(lookupDomainSecurityRecords);

const { emailDnsSecurityCheck } = await import("./emailDnsSecurity.js");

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

describe("emailDnsSecurityCheck", () => {
  it("finds nothing when SPF, DMARC, and CAA are all present", async () => {
    lookupDomainSecurityRecordsMock.mockResolvedValue({ hasSpf: true, hasDmarc: true, hasCaa: true });

    const findings = await emailDnsSecurityCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toEqual([]);
  });

  it("flags only DMARC when it's the only one missing", async () => {
    lookupDomainSecurityRecordsMock.mockResolvedValue({ hasSpf: true, hasDmarc: false, hasCaa: true });

    const findings = await emailDnsSecurityCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("No DMARC record found");
    expect(findings[0].severity).toBe(6);
  });

  it("flags all three, at their respective severities, when none exist", async () => {
    lookupDomainSecurityRecordsMock.mockResolvedValue({ hasSpf: false, hasDmarc: false, hasCaa: false });

    const findings = await emailDnsSecurityCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toHaveLength(3);
    const byTitle = Object.fromEntries(findings.map((f) => [f.title, f]));
    expect(byTitle["No SPF record found"].severity).toBe(5);
    expect(byTitle["No DMARC record found"].severity).toBe(6);
    expect(byTitle["No CAA record found"].severity).toBe(3);
  });

  it("strips a leading www. before looking up records, so the apex domain is checked instead of the www subdomain", async () => {
    lookupDomainSecurityRecordsMock.mockResolvedValue({ hasSpf: true, hasDmarc: true, hasCaa: true });

    await emailDnsSecurityCheck.run(baseInput(fakeLive("https://www.example.com")));

    expect(lookupDomainSecurityRecordsMock).toHaveBeenCalledWith("example.com");
  });

  it("does not strip www when it isn't a leading label (e.g. a hostname that merely contains it)", async () => {
    lookupDomainSecurityRecordsMock.mockResolvedValue({ hasSpf: true, hasDmarc: true, hasCaa: true });

    await emailDnsSecurityCheck.run(baseInput(fakeLive("https://wwwexample.com")));

    expect(lookupDomainSecurityRecordsMock).toHaveBeenCalledWith("wwwexample.com");
  });

  it("returns no findings when there is no live target", async () => {
    lookupDomainSecurityRecordsMock.mockClear();

    const findings = await emailDnsSecurityCheck.run({
      ctx: {
        target: { hasRepo: false },
        intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
        passiveSignals: { detectedEcosystems: [] },
        flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
      },
    });

    expect(findings).toEqual([]);
    expect(lookupDomainSecurityRecordsMock).not.toHaveBeenCalled();
  });
});
