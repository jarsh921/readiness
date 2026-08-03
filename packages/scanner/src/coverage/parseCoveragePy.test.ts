import { describe, it, expect } from "vitest";
import { parseCoveragePy } from "./parseCoveragePy.js";

describe("parseCoveragePy", () => {
  it("extracts per-file percent_covered", () => {
    const raw = JSON.stringify({
      files: {
        "app/foo.py": { summary: { percent_covered: 0 } },
        "app/bar.py": { summary: { percent_covered: 87.5 } },
      },
    });
    const report = parseCoveragePy(raw, "coverage.json");
    expect(report).toBeDefined();
    expect(report!.ecosystem).toBe("pip");
    expect(report!.perFile).toEqual([
      { rawPath: "app/foo.py", coveredPct: 0 },
      { rawPath: "app/bar.py", coveredPct: 87.5 },
    ]);
  });

  it("returns undefined when the files key is missing", () => {
    expect(parseCoveragePy(JSON.stringify({ totals: {} }), "x")).toBeUndefined();
  });

  it("returns undefined for malformed JSON", () => {
    expect(parseCoveragePy("{bad", "x")).toBeUndefined();
  });
});
