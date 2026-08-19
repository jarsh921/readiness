import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { detectUncoveredProjects } from "./detectUncoveredProjects.js";

const FIXTURES = join(import.meta.dirname, "../../../../fixtures");

describe("detectUncoveredProjects", () => {
  it("does NOT flag a .NET target as uncovered/unsupported — regression: it was detected but missing from SUPPORTED_LABELS, printing a false 'no checks exist for .NET' warning even though dependency-CVE/error-monitoring/test-coverage checks do run for it", async () => {
    const results = await detectUncoveredProjects(join(FIXTURES, "sample-dotnet"));
    const selfEntry = results.find((p) => p.isTarget);
    expect(selfEntry).toBeUndefined();
  });

  it("does NOT flag a Rust/Cargo target as uncovered/unsupported now that dependency-CVE/error-monitoring/test-coverage checks run for it", async () => {
    const results = await detectUncoveredProjects(join(FIXTURES, "sample-rust"));
    const selfEntry = results.find((p) => p.isTarget);
    expect(selfEntry).toBeUndefined();
  });

  it("does NOT flag a Gradle target as uncovered/unsupported now that dependency-CVE/error-monitoring/test-coverage checks run for it", async () => {
    const results = await detectUncoveredProjects(join(FIXTURES, "sample-gradle"));
    const selfEntry = results.find((p) => p.isTarget);
    expect(selfEntry).toBeUndefined();
  });

  it("does NOT flag an iOS target as uncovered/unsupported now that dependency-CVE/error-monitoring/test-coverage checks run for it", async () => {
    const results = await detectUncoveredProjects(join(FIXTURES, "sample-ios"));
    const selfEntry = results.find((p) => p.isTarget);
    expect(selfEntry).toBeUndefined();
  });

  it("still flags a genuinely unsupported ecosystem (e.g. Go) as uncovered — regression guard for the SUPPORTED_LABELS addition above", async () => {
    const results = await detectUncoveredProjects(join(FIXTURES, "sample-go-stub"));
    const selfEntry = results.find((p) => p.isTarget);
    expect(selfEntry).toMatchObject({ ecosystem: "Go", supported: false });
  });
});
