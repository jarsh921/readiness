import { describe, expect, it } from "vitest";
import { join } from "node:path";
import type { CheckInput, PassiveSignals, RepoHandle } from "@readiness/core";
import { missingTestCoverageCheck } from "./missingTestCoverage.js";
import { createLocalRepoReader } from "../../repo/localRepoReader.js";
import { buildRepoHandleFromReader } from "../../repo/buildRepoHandle.js";
import { detectEcosystems } from "../../repo/detectEcosystems.js";

const FIXTURES = join(import.meta.dirname, "../../../../../fixtures");

async function buildInput(fixtureDir: string): Promise<CheckInput> {
  const reader = createLocalRepoReader(fixtureDir);
  const repo: RepoHandle = await buildRepoHandleFromReader(reader, fixtureDir);
  const detectedEcosystems = await detectEcosystems(reader);
  const passiveSignals: PassiveSignals = { detectedEcosystems, detectedFramework: "unknown" };

  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "public", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: false, source: "default-conservative" },
      passiveSignals,
      flags: { fix: false, dryRun: true, yes: true, format: "json", sort: "risk" },
    },
    repo,
  };
}

describe("missingTestCoverageCheck", () => {
  it("finds nothing for a repo with real unit tests and e2e tooling", async () => {
    const input = await buildInput(join(FIXTURES, "sample-app-tested"));
    const findings = await missingTestCoverageCheck.run(input);
    expect(findings).toEqual([]);
  });

  it("flags no-tests:npm (and suppresses no-e2e as redundant) for an untested npm UI app", async () => {
    const input = await buildInput(join(FIXTURES, "sample-vite"));
    const findings = await missingTestCoverageCheck.run(input);

    const ids = findings.map((f) => f.id);
    expect(ids).toContain("functional.missing-test-coverage:no-tests:npm");
    expect(ids).not.toContain("functional.missing-test-coverage:no-e2e:npm");
    expect(findings).toHaveLength(1);
  });

  it("flags no-tests:pip and never fires the npm-only e2e check for a Python repo", async () => {
    const input = await buildInput(join(FIXTURES, "sample-python"));
    const findings = await missingTestCoverageCheck.run(input);

    const ids = findings.map((f) => f.id);
    expect(ids).toContain("functional.missing-test-coverage:no-tests:pip");
    expect(ids.some((id) => id.includes("no-e2e"))).toBe(false);
    expect(findings).toHaveLength(1);
  });

  it("finds nothing for a dotnet repo with a real *Tests.cs file (fixtures/sample-dotnet)", async () => {
    const input = await buildInput(join(FIXTURES, "sample-dotnet"));
    const findings = await missingTestCoverageCheck.run(input);
    expect(findings).toEqual([]);
  });

  it("flags no-tests:dotnet for an untested .csproj project", async () => {
    const input = await buildInput(join(FIXTURES, "sample-dotnet-untested"));
    const findings = await missingTestCoverageCheck.run(input);

    const ids = findings.map((f) => f.id);
    expect(ids).toContain("functional.missing-test-coverage:no-tests:dotnet");
    expect(findings).toHaveLength(1);
  });

  it("finds nothing for a cargo repo with an inline #[cfg(test)] block and a tests/ integration test (fixtures/sample-rust)", async () => {
    const input = await buildInput(join(FIXTURES, "sample-rust"));
    const findings = await missingTestCoverageCheck.run(input);
    expect(findings).toEqual([]);
  });

  it("flags no-tests:cargo for a crate with no #[cfg(test)]/#[test] anywhere and no tests/ directory — content-based, not just filename globbing", async () => {
    const input = await buildInput(join(FIXTURES, "sample-rust-untested"));
    const findings = await missingTestCoverageCheck.run(input);

    const ids = findings.map((f) => f.id);
    expect(ids).toContain("functional.missing-test-coverage:no-tests:cargo");
    expect(findings).toHaveLength(1);
  });
});
