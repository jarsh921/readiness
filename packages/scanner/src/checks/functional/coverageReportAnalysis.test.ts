import { describe, it, expect } from "vitest";
import type { CheckInput, Finding, PassiveSignals, RepoHandle } from "@readiness/core";
import { coverageReportAnalysisCheck, pathsRefer } from "./coverageReportAnalysis.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return Object.keys(files);
    },
    packageJson: {},
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates: new Set(),
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
  };
}

function baseInput(repo: RepoHandle, opts: { priorFindings?: Finding[] } = {}): CheckInput {
  const passiveSignals: PassiveSignals = { detectedEcosystems: ["npm"] };
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals,
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
    priorFindings: opts.priorFindings ?? [],
  };
}

function findingOn(file: string, title = "Some other check flagged this file"): Finding {
  return {
    id: `security.dummy:${file}`,
    checkId: "security.dummy",
    domain: "security",
    title,
    detail: "x",
    severity: 4,
    confidence: 0.8,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "x", fixAvailable: false },
    locator: { file },
  };
}

describe("pathsRefer", () => {
  it("matches identical paths", () => {
    expect(pathsRefer("src/foo.ts", "src/foo.ts")).toBe(true);
  });

  it("matches an absolute coverage path against a repo-relative path", () => {
    expect(pathsRefer("/Users/dev/project/src/foo.ts", "src/foo.ts")).toBe(true);
  });

  it("does not false-positive-match a differently-named sibling with the same suffix", () => {
    expect(pathsRefer("xsrc/foo.ts", "src/foo.ts")).toBe(false);
  });
});

describe("coverageReportAnalysisCheck", () => {
  it("returns [] when no coverage report is found", async () => {
    const repo = fakeRepo({ "src/foo.ts": "export const x = 1;" });
    const findings = await coverageReportAnalysisCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("emits a severity-10 compound-risk finding for 0% coverage + flagged + sensitive", async () => {
    const repo = fakeRepo({
      "coverage/coverage-summary.json": JSON.stringify({
        "src/webhooks/stripeWebhook.ts": { lines: { pct: 0 } },
      }),
      "src/webhooks/stripeWebhook.ts": "import Stripe from 'stripe';\nstripe.webhooks.constructEvent(body, sig, secret);",
    });
    const findings = await coverageReportAnalysisCheck.run(
      baseInput(repo, { priorFindings: [findingOn("src/webhooks/stripeWebhook.ts", "Missing RLS policy")] }),
    );
    const compound = findings.find((f) => f.id.includes("compound-risk:"));
    expect(compound).toBeDefined();
    expect(compound!.severity).toBe(10);
    expect(compound!.confidence).toBe(0.75);
    expect(compound!.locator?.file).toBe("src/webhooks/stripeWebhook.ts");
  });

  it("emits a severity-8 finding for 0% coverage + flagged only (no sensitivity match)", async () => {
    const repo = fakeRepo({
      "coverage/coverage-summary.json": JSON.stringify({
        "src/utils/format.ts": { lines: { pct: 0 } },
      }),
      "src/utils/format.ts": "export function format(x: number) { return String(x); }",
    });
    const findings = await coverageReportAnalysisCheck.run(
      baseInput(repo, { priorFindings: [findingOn("src/utils/format.ts")] }),
    );
    const flagged = findings.find((f) => f.id.includes("flagged-untested:"));
    expect(flagged).toBeDefined();
    expect(flagged!.severity).toBe(8);
    expect(flagged!.confidence).toBe(0.6);
  });

  it("emits a severity-6 finding for 0% coverage + sensitivity match only (no other finding)", async () => {
    const repo = fakeRepo({
      "coverage/coverage-summary.json": JSON.stringify({
        "src/auth/login.ts": { lines: { pct: 0 } },
      }),
      "src/auth/login.ts": "export function login() {}",
    });
    const findings = await coverageReportAnalysisCheck.run(baseInput(repo));
    const sensitive = findings.find((f) => f.id.includes("sensitive-untested:"));
    expect(sensitive).toBeDefined();
    expect(sensitive!.severity).toBe(6);
    expect(sensitive!.confidence).toBe(0.5);
  });

  it("does not emit a finding for a well-covered sensitive+flagged file", async () => {
    const repo = fakeRepo({
      "coverage/coverage-summary.json": JSON.stringify({
        "src/auth/login.ts": { lines: { pct: 95 } },
      }),
      "src/auth/login.ts": "export function login() {}",
    });
    const findings = await coverageReportAnalysisCheck.run(
      baseInput(repo, { priorFindings: [findingOn("src/auth/login.ts")] }),
    );
    expect(findings).toEqual([]);
  });

  it("does not emit a finding for 1-29% coverage with only one of flagged/sensitive", async () => {
    const repo = fakeRepo({
      "coverage/coverage-summary.json": JSON.stringify({
        "src/auth/login.ts": { lines: { pct: 15 } },
      }),
      "src/auth/login.ts": "export function login() {}",
    });
    const findings = await coverageReportAnalysisCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("emits a severity-8 compound-risk-partial finding for 1-29% coverage + flagged + sensitive", async () => {
    const repo = fakeRepo({
      "coverage/coverage-summary.json": JSON.stringify({
        "src/auth/login.ts": { lines: { pct: 15 } },
      }),
      "src/auth/login.ts": "export function login() {}",
    });
    const findings = await coverageReportAnalysisCheck.run(
      baseInput(repo, { priorFindings: [findingOn("src/auth/login.ts")] }),
    );
    const partial = findings.find((f) => f.id.includes("compound-risk-partial:"));
    expect(partial).toBeDefined();
    expect(partial!.severity).toBe(8);
    expect(partial!.confidence).toBe(0.65);
  });

  it("caps individual findings at 10 and rolls the rest into one summary finding", async () => {
    const files: Record<string, string> = {};
    const summary: Record<string, unknown> = {};
    for (let i = 0; i < 13; i++) {
      const path = `src/auth/login${i}.ts`;
      files[path] = "export function login() {}";
      summary[path] = { lines: { pct: 0 } };
    }
    files["coverage/coverage-summary.json"] = JSON.stringify(summary);

    const findings = await coverageReportAnalysisCheck.run(baseInput(fakeRepo(files)));
    const individual = findings.filter((f) => f.id.includes("sensitive-untested:"));
    const rollup = findings.find((f) => f.id === "functional.coverage-report-analysis:rollup");

    expect(individual).toHaveLength(10);
    expect(rollup).toBeDefined();
    expect(rollup!.title).toContain("3 more");
  });

  it("emits a transparency finding when a coverage entry can't be matched to a real repo file", async () => {
    const repo = fakeRepo({
      "coverage/coverage-summary.json": JSON.stringify({
        "/some/other/machine/path/ghost.ts": { lines: { pct: 0 } },
      }),
      "src/real.ts": "export const x = 1;",
    });
    const findings = await coverageReportAnalysisCheck.run(baseInput(repo));
    const transparency = findings.find((f) => f.id === "functional.coverage-report-analysis:unmatched-entries");
    expect(transparency).toBeDefined();
    expect(transparency!.severity).toBe(2);
    expect(transparency!.confidence).toBe(1);
  });
});
