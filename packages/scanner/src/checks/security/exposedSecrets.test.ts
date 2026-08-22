import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle } from "@readiness/core";
import { exposedSecretsCheck } from "./exposedSecrets.js";

function fakeLive(pages: Record<string, string>): LiveHandle {
  return {
    baseUrl: "https://example.com",
    async fetchPage(path: string) {
      const key = path.startsWith("http") ? new URL(path).pathname : path;
      const body = pages[key];
      if (body === undefined) throw new Error(`unexpected fetch: ${path}`);
      return { status: 200, headers: new Headers(), body };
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

const AWS_KEY = `AKIA${"A".repeat(16)}`;

describe("exposedSecretsCheck", () => {
  it("finds a secret in the homepage HTML itself", async () => {
    const findings = await exposedSecretsCheck.run(baseInput(fakeLive({ "/": `const key = "${AWS_KEY}";` })));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.url).toBe("https://example.com");
  });

  it("finds a secret inside a same-origin script referenced by the homepage", async () => {
    const findings = await exposedSecretsCheck.run(
      baseInput(
        fakeLive({
          "/": '<script src="/_next/static/chunks/main-abc.js"></script>',
          "/_next/static/chunks/main-abc.js": `var k="${AWS_KEY}";`,
        }),
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.url).toBe("https://example.com/_next/static/chunks/main-abc.js");
  });

  it("resolves a same-origin script referenced by a query-stringed URL (e.g. cache-busted) — regression: an earlier, duplicated version of the same-origin-script extractor required a literal trailing .js, which a query string like ?v=123 breaks", async () => {
    const findings = await exposedSecretsCheck.run(
      baseInput(
        fakeLive({
          "/": '<script src="/assets/index.js?v=abc123"></script>',
          "/assets/index.js?v=abc123": `var k="${AWS_KEY}";`,
        }),
      ),
    );
    expect(findings).toHaveLength(1);
  });

  it("never fetches a cross-origin script", async () => {
    const fetched: string[] = [];
    const live: LiveHandle = {
      baseUrl: "https://example.com",
      async fetchPage(path: string) {
        fetched.push(path);
        return { status: 200, headers: new Headers(), body: '<script src="https://cdn.example-analytics.test/a.js"></script>' };
      },
      crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
    };
    const findings = await exposedSecretsCheck.run(baseInput(live));
    expect(findings).toEqual([]);
    expect(fetched).toEqual(["/"]);
  });

  it("does not fail the whole check when one referenced script is unreachable", async () => {
    const findings = await exposedSecretsCheck.run(
      baseInput(
        fakeLive({
          "/": '<script src="/broken.js"></script><script src="/ok.js"></script>',
          "/ok.js": `var k="${AWS_KEY}";`,
        }),
      ),
    );
    expect(findings).toHaveLength(1);
  });

  it("deduplicates the same secret value found in multiple places", async () => {
    const findings = await exposedSecretsCheck.run(
      baseInput(
        fakeLive({
          "/": `<script src="/a.js"></script>const k="${AWS_KEY}";`,
          "/a.js": `var k="${AWS_KEY}";`,
        }),
      ),
    );
    expect(findings).toHaveLength(1);
  });

  it("returns [] when there's no live target", async () => {
    const findings = await exposedSecretsCheck.run({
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
