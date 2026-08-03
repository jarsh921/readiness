import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseJacoco } from "./parseJacoco.js";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/sample-maven", import.meta.url));

describe("parseJacoco", () => {
  it("extracts per-file line coverage from a single package/single sourcefile report", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<report name="module-a">
  <package name="com/example">
    <sourcefile name="Foo.java">
      <counter type="INSTRUCTION" missed="10" covered="5"/>
      <counter type="LINE" missed="3" covered="7"/>
      <counter type="METHOD" missed="1" covered="2"/>
    </sourcefile>
    <counter type="LINE" missed="3" covered="7"/>
  </package>
  <counter type="LINE" missed="3" covered="7"/>
</report>`;
    const report = parseJacoco(xml, "module-a/target/site/jacoco/jacoco.xml");
    expect(report).toBeDefined();
    expect(report!.ecosystem).toBe("maven");
    expect(report!.perFile).toEqual([{ rawPath: "com/example/Foo.java", coveredPct: 70 }]);
  });

  it("handles multiple packages and multiple sourcefiles (array shape)", () => {
    const xml = `<report>
  <package name="com/example">
    <sourcefile name="Foo.java">
      <counter type="LINE" missed="0" covered="10"/>
    </sourcefile>
    <sourcefile name="Bar.java">
      <counter type="LINE" missed="10" covered="0"/>
    </sourcefile>
  </package>
  <package name="com/other">
    <sourcefile name="Baz.java">
      <counter type="LINE" missed="5" covered="5"/>
    </sourcefile>
  </package>
</report>`;
    const report = parseJacoco(xml, "x");
    expect(report!.perFile).toEqual([
      { rawPath: "com/example/Foo.java", coveredPct: 100 },
      { rawPath: "com/example/Bar.java", coveredPct: 0 },
      { rawPath: "com/other/Baz.java", coveredPct: 50 },
    ]);
  });

  it("treats a sourcefile with zero total lines as fully covered", () => {
    const xml = `<report>
  <package name="com/example">
    <sourcefile name="Empty.java">
      <counter type="LINE" missed="0" covered="0"/>
    </sourcefile>
  </package>
</report>`;
    const report = parseJacoco(xml, "x");
    expect(report!.perFile).toEqual([{ rawPath: "com/example/Empty.java", coveredPct: 100 }]);
  });

  it("returns undefined for malformed XML", () => {
    expect(parseJacoco("<report><package", "x")).toBeUndefined();
  });

  it("returns undefined when there are no packages", () => {
    expect(parseJacoco("<report></report>", "x")).toBeUndefined();
  });

  it("parses the real multi-module sample-maven fixture (module-a's jacoco.xml, including its DOCTYPE)", () => {
    const xml = readFileSync(`${FIXTURE_ROOT}/module-a/target/site/jacoco/jacoco.xml`, "utf-8");
    const report = parseJacoco(xml, "module-a/target/site/jacoco/jacoco.xml");
    expect(report).toBeDefined();
    expect(report!.perFile).toEqual([{ rawPath: "com/example/modulea/SomeController.java", coveredPct: 0 }]);
  });
});
