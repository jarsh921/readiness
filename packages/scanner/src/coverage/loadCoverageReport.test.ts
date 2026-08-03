import { describe, it, expect } from "vitest";
import type { RepoReader } from "@readiness/core";
import { loadCoverageReports } from "./loadCoverageReport.js";

function fakeReader(files: Record<string, string>, globResult: string[] = []): RepoReader {
  return {
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return globResult;
    },
  };
}

describe("loadCoverageReports", () => {
  it("returns [] when no ecosystems are detected", async () => {
    const reader = fakeReader({});
    expect(await loadCoverageReports(reader, [])).toEqual([]);
  });

  it("returns [] when npm is detected but no report file exists", async () => {
    const reader = fakeReader({});
    expect(await loadCoverageReports(reader, ["npm"])).toEqual([]);
  });

  it("prefers coverage-summary.json over coverage-final.json for npm", async () => {
    const reader = fakeReader({
      "coverage/coverage-summary.json": JSON.stringify({ "src/foo.ts": { lines: { pct: 42 } } }),
      "coverage/coverage-final.json": JSON.stringify({ "src/foo.ts": { s: { "0": 0 } } }),
    });
    const reports = await loadCoverageReports(reader, ["npm"]);
    expect(reports).toHaveLength(1);
    expect(reports[0].source).toBe("coverage/coverage-summary.json");
    expect(reports[0].perFile).toEqual([{ rawPath: "src/foo.ts", coveredPct: 42 }]);
  });

  it("falls back to coverage-final.json when coverage-summary.json is absent", async () => {
    const reader = fakeReader({
      "coverage/coverage-final.json": JSON.stringify({ "src/foo.ts": { s: { "0": 1, "1": 0 } } }),
    });
    const reports = await loadCoverageReports(reader, ["npm"]);
    expect(reports).toHaveLength(1);
    expect(reports[0].source).toBe("coverage/coverage-final.json");
  });

  it("loads a pip coverage.json report", async () => {
    const reader = fakeReader({
      "coverage.json": JSON.stringify({ files: { "app/foo.py": { summary: { percent_covered: 33 } } } }),
    });
    const reports = await loadCoverageReports(reader, ["pip"]);
    expect(reports).toEqual([
      { ecosystem: "pip", source: "coverage.json", perFile: [{ rawPath: "app/foo.py", coveredPct: 33 }] },
    ]);
  });

  it("enumerates maven modules via pom.xml glob and merges jacoco reports across modules", async () => {
    const jacocoXml = (pct: number) => `<report><package name="com/example"><sourcefile name="Foo.java"><counter type="LINE" missed="${100 - pct}" covered="${pct}"/></sourcefile></package></report>`;
    const reader = fakeReader(
      {
        "target/site/jacoco/jacoco.xml": jacocoXml(80),
        "module-a/target/site/jacoco/jacoco.xml": jacocoXml(20),
      },
      ["pom.xml", "module-a/pom.xml"],
    );
    const reports = await loadCoverageReports(reader, ["maven"]);
    expect(reports).toHaveLength(1);
    expect(reports[0].ecosystem).toBe("maven");
    expect(reports[0].perFile).toHaveLength(2);
    expect(reports[0].perFile.map((f) => f.coveredPct)).toEqual([80, 20]);
  });

  it("combines reports across multiple detected ecosystems", async () => {
    const reader = fakeReader({
      "coverage/coverage-summary.json": JSON.stringify({ "src/foo.ts": { lines: { pct: 10 } } }),
      "coverage.json": JSON.stringify({ files: { "app/foo.py": { summary: { percent_covered: 20 } } } }),
    });
    const reports = await loadCoverageReports(reader, ["npm", "pip"]);
    expect(reports).toHaveLength(2);
  });
});
