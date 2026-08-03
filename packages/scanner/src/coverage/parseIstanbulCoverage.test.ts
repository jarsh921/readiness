import { describe, it, expect } from "vitest";
import { parseIstanbulSummary, parseIstanbulFinal } from "./parseIstanbulCoverage.js";

describe("parseIstanbulSummary", () => {
  it("extracts per-file line pct, skipping the total key", () => {
    const raw = JSON.stringify({
      total: { lines: { pct: 50 } },
      "/repo/src/foo.ts": { lines: { pct: 0 } },
      "/repo/src/bar.ts": { lines: { pct: 100 } },
    });
    const report = parseIstanbulSummary(raw, "coverage/coverage-summary.json");
    expect(report).toBeDefined();
    expect(report!.ecosystem).toBe("npm");
    expect(report!.perFile).toEqual([
      { rawPath: "/repo/src/foo.ts", coveredPct: 0 },
      { rawPath: "/repo/src/bar.ts", coveredPct: 100 },
    ]);
  });

  it("returns undefined for malformed JSON", () => {
    expect(parseIstanbulSummary("{not json", "x")).toBeUndefined();
  });

  it("returns undefined for non-object JSON", () => {
    expect(parseIstanbulSummary("42", "x")).toBeUndefined();
  });
});

describe("parseIstanbulFinal", () => {
  it("derives pct from the statement hit-count map", () => {
    const raw = JSON.stringify({
      "/repo/src/foo.ts": { s: { "0": 0, "1": 0, "2": 1, "3": 1 } },
      "/repo/src/bar.ts": { s: { "0": 5, "1": 3 } },
    });
    const report = parseIstanbulFinal(raw, "coverage/coverage-final.json");
    expect(report).toBeDefined();
    expect(report!.perFile).toEqual([
      { rawPath: "/repo/src/foo.ts", coveredPct: 50 },
      { rawPath: "/repo/src/bar.ts", coveredPct: 100 },
    ]);
  });

  it("treats a file with zero statements as fully covered", () => {
    const raw = JSON.stringify({ "/repo/src/empty.ts": { s: {} } });
    const report = parseIstanbulFinal(raw, "x");
    expect(report!.perFile).toEqual([{ rawPath: "/repo/src/empty.ts", coveredPct: 100 }]);
  });

  it("returns undefined for malformed JSON", () => {
    expect(parseIstanbulFinal("not json at all", "x")).toBeUndefined();
  });
});
