import { describe, it, expect } from "vitest";
import type { CheckInput, CrawlResult, LiveHandle } from "@readiness/core";
import { consoleErrorsCheck } from "./consoleErrors.js";

function fakeLive(consoleErrors: CrawlResult["consoleErrors"]): LiveHandle {
  return {
    baseUrl: "http://example.com",
    async fetchPage() {
      return { status: 200, headers: new Headers(), body: "" };
    },
    crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors },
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

describe("consoleErrorsCheck", () => {
  it("returns [] when nothing was captured", async () => {
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive([])));
    expect(findings).toEqual([]);
  });

  it("flags an uncaught exception at higher severity than a console.error", async () => {
    const errors: CrawlResult["consoleErrors"] = [
      { pageUrl: "http://example.com/", message: "TypeError: x is not a function", source: "uncaught-exception" },
      { pageUrl: "http://example.com/about", message: "Failed to fetch analytics", source: "console" },
    ];
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive(errors)));
    expect(findings).toHaveLength(2);
    const uncaught = findings.find((f) => f.title === "Uncaught JavaScript exception on page load");
    const consoleErr = findings.find((f) => f.title === "Console error on page load");
    expect(uncaught?.severity).toBe(6);
    expect(consoleErr?.severity).toBe(4);
  });

  it("aggregates the same message across multiple pages into one finding", async () => {
    const errors: CrawlResult["consoleErrors"] = [
      { pageUrl: "http://example.com/", message: "Cannot read properties of undefined", source: "uncaught-exception" },
      { pageUrl: "http://example.com/about", message: "Cannot read properties of undefined", source: "uncaught-exception" },
    ];
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive(errors)));
    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toContain("seen on 2 pages");
  });

  it("lists every distinct page that triggered the same message in locator.urls", async () => {
    const errors: CrawlResult["consoleErrors"] = [
      { pageUrl: "http://example.com/", message: "Cannot read properties of undefined", source: "uncaught-exception" },
      { pageUrl: "http://example.com/about", message: "Cannot read properties of undefined", source: "uncaught-exception" },
      { pageUrl: "http://example.com/", message: "Cannot read properties of undefined", source: "uncaught-exception" },
    ];
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive(errors)));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.url).toBe("http://example.com/");
    expect(findings[0].locator?.urls).toEqual(["http://example.com/", "http://example.com/about"]);
  });

  it("leaves locator.urls unset when a message was only seen on one page", async () => {
    const errors: CrawlResult["consoleErrors"] = [{ pageUrl: "http://example.com/", message: "boom", source: "uncaught-exception" }];
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive(errors)));
    expect(findings[0].locator?.urls).toBeUndefined();
  });

  it("sorts uncaught exceptions ahead of console errors regardless of page count", async () => {
    const errors: CrawlResult["consoleErrors"] = [
      { pageUrl: "http://example.com/a", message: "console noise", source: "console" },
      { pageUrl: "http://example.com/b", message: "console noise", source: "console" },
      { pageUrl: "http://example.com/c", message: "console noise", source: "console" },
      { pageUrl: "http://example.com/", message: "real crash", source: "uncaught-exception" },
    ];
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive(errors)));
    expect(findings[0].detail).toContain("real crash");
  });

  it("caps individual findings at 10 and rolls the rest into one summary finding", async () => {
    const errors: CrawlResult["consoleErrors"] = [];
    for (let i = 0; i < 13; i++) {
      errors.push({ pageUrl: "http://example.com/", message: `error ${i}`, source: "console" });
    }
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive(errors)));
    const individual = findings.filter((f) => f.id !== "functional.console-errors:rollup");
    const rollup = findings.find((f) => f.id === "functional.console-errors:rollup");
    expect(individual).toHaveLength(10);
    expect(rollup).toBeDefined();
    expect(rollup!.title).toContain("3 more");
  });

  it("never sets fixAvailable: true", async () => {
    const errors: CrawlResult["consoleErrors"] = [{ pageUrl: "http://example.com/", message: "boom", source: "uncaught-exception" }];
    const findings = await consoleErrorsCheck.run(baseInput(fakeLive(errors)));
    expect(findings.every((f) => f.remediation.fixAvailable === false)).toBe(true);
  });

  it("returns no findings when there is no live target", async () => {
    const findings = await consoleErrorsCheck.run({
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
