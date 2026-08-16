import { describe, it, expect, vi } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { getCertificateInfo } from "../../tls/certInfo.js";

vi.mock("../../tls/certInfo.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../tls/certInfo.js")>();
  return { ...actual, getCertificateInfo: vi.fn() };
});

const getCertificateInfoMock = vi.mocked(getCertificateInfo);

const { tlsCertExpiryCheck } = await import("./tlsCertExpiry.js");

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

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toUTCString();
}

describe("tlsCertExpiryCheck", () => {
  it("finds nothing for a valid certificate with plenty of time left", async () => {
    getCertificateInfoMock.mockResolvedValue({ authorized: true, validFrom: daysFromNow(-300), validTo: daysFromNow(60) });

    const findings = await tlsCertExpiryCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toEqual([]);
  });

  it("flags an untrusted/invalid certificate regardless of its expiry date", async () => {
    getCertificateInfoMock.mockResolvedValue({ authorized: false, authorizationError: "HOSTNAME_MISMATCH", validTo: daysFromNow(200) });

    const findings = await tlsCertExpiryCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("TLS certificate is not valid/trusted");
    expect(findings[0].severity).toBe(9);
    expect(findings[0].detail).toContain("HOSTNAME_MISMATCH");
  });

  it("flags an already-expired certificate at the highest severity", async () => {
    getCertificateInfoMock.mockResolvedValue({ authorized: true, validFrom: daysFromNow(-400), validTo: daysFromNow(-5) });

    const findings = await tlsCertExpiryCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("TLS certificate has expired");
    expect(findings[0].severity).toBe(10);
  });

  it("routes an authorization failure of CERT_HAS_EXPIRED to the expired finding, not the generic invalid one — regression for real behavior seen live against badssl.com's expired.badssl.com, where Node reports authorized:false rather than authorized:true with a past date", async () => {
    getCertificateInfoMock.mockResolvedValue({ authorized: false, authorizationError: "CERT_HAS_EXPIRED", validFrom: daysFromNow(-4000), validTo: daysFromNow(-3997) });

    const findings = await tlsCertExpiryCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("TLS certificate has expired");
    expect(findings[0].severity).toBe(10);
  });

  it("flags a certificate expiring within 14 days as expiring-soon, not expired", async () => {
    getCertificateInfoMock.mockResolvedValue({ authorized: true, validFrom: daysFromNow(-80), validTo: daysFromNow(5) });

    const findings = await tlsCertExpiryCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("TLS certificate expires soon");
    expect(findings[0].severity).toBe(6);
  });

  it("returns no findings when the connection can't be established at all (e.g. no TLS listener)", async () => {
    getCertificateInfoMock.mockResolvedValue(undefined);

    const findings = await tlsCertExpiryCheck.run(baseInput(fakeLive("https://example.com")));

    expect(findings).toEqual([]);
  });

  it("skips entirely for a plain-HTTP target — no TLS surface to check", async () => {
    getCertificateInfoMock.mockClear();

    const findings = await tlsCertExpiryCheck.run(baseInput(fakeLive("http://example.com")));

    expect(findings).toEqual([]);
    expect(getCertificateInfoMock).not.toHaveBeenCalled();
  });

  it("returns no findings when there is no live target", async () => {
    const findings = await tlsCertExpiryCheck.run({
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
