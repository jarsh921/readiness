import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { missingCompressionCheck } from "./missingCompression.js";

const LARGE_BODY = "x".repeat(2000);

function fakeLive(body: string, contentEncoding?: string): LiveHandle {
  const headers = new Headers();
  if (contentEncoding) headers.set("content-encoding", contentEncoding);
  return {
    baseUrl: "https://example.com",
    async fetchPage() {
      return { status: 200, headers, body };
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

describe("missingCompressionCheck", () => {
  it("finds nothing when the response is gzip-compressed", async () => {
    const findings = await missingCompressionCheck.run(baseInput(fakeLive(LARGE_BODY, "gzip")));
    expect(findings).toEqual([]);
  });

  it("finds nothing when the response is brotli-compressed", async () => {
    const findings = await missingCompressionCheck.run(baseInput(fakeLive(LARGE_BODY, "br")));
    expect(findings).toEqual([]);
  });

  it("flags a large response served with no Content-Encoding at all", async () => {
    const findings = await missingCompressionCheck.run(baseInput(fakeLive(LARGE_BODY)));
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("Response compression not enabled");
  });

  it("does not flag a small response, where compression overhead may not be worth it", async () => {
    const findings = await missingCompressionCheck.run(baseInput(fakeLive("tiny")));
    expect(findings).toEqual([]);
  });

  it("returns no findings when there is no live target", async () => {
    const findings = await missingCompressionCheck.run({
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
