import { describe, it, expect } from "vitest";
import type { Finding, RepoHandle } from "@readiness/core";
import type { LlmFixClient, GenerateFixInput, GenerateFixOutput } from "./llmFixClient.js";
import { LlmFixBudget } from "./llmCost.js";
import { computeLlmFixesForPR } from "./computeLlmFixesForPR.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "owner/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return [];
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

function finding(checkId: string, file: string, title = "x"): Finding {
  return {
    id: `${checkId}:${file}`,
    checkId,
    domain: "reliability",
    title,
    detail: "x",
    severity: 5,
    confidence: 1,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "x", fixAvailable: false },
    locator: { file },
  };
}

class FakeLlmFixClient implements LlmFixClient {
  constructor(private readonly respond: (input: GenerateFixInput) => GenerateFixOutput) {}
  async generateFix(input: GenerateFixInput): Promise<GenerateFixOutput> {
    return this.respond(input);
  }
}

describe("computeLlmFixesForPR", () => {
  it("filters findings down to the LLM-fixable allowlist before ever calling the client", async () => {
    const repo = fakeRepo({ "a.ts": "orig-a", "b.ts": "orig-b" });
    const calledPaths: string[] = [];
    const client = new FakeLlmFixClient((input) => {
      calledPaths.push(input.filePath);
      return { result: { applicable: true, newContent: `fixed-${input.filePath}` }, usage: { inputTokens: 100, outputTokens: 50 } };
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const findings = [
      finding("reliability.n-plus-one-query", "a.ts"), // allowlisted
      finding("security.missing-rls", "b.ts"), // not allowlisted — needs schema knowledge, no fix function exists for it at all
    ];

    const { fixResults, changedFiles } = await computeLlmFixesForPR(findings, repo, client, budget);

    expect(calledPaths).toEqual(["a.ts"]);
    expect(fixResults).toHaveLength(1);
    expect(fixResults[0]).toMatchObject({ checkId: "reliability.n-plus-one-query", applied: true });
    expect(changedFiles).toEqual([{ path: "a.ts", newContent: "fixed-a.ts" }]);
  });

  it("lets a later finding in the batch build on an earlier finding's fix to the same file, composing rather than clobbering", async () => {
    const repo = fakeRepo({ "shared.ts": "original" });
    const client = new FakeLlmFixClient((input) => ({
      result: { applicable: true, newContent: `${input.fileContent} + fix-for-${input.findingTitle}` },
      usage: { inputTokens: 100, outputTokens: 50 },
    }));
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const findings = [
      finding("reliability.n-plus-one-query", "shared.ts", "first issue"),
      finding("security.missing-csrf-protection", "shared.ts", "second issue"),
    ];

    const { fixResults, changedFiles } = await computeLlmFixesForPR(findings, repo, client, budget);

    expect(fixResults.every((r) => r.applied)).toBe(true);
    expect(changedFiles).toHaveLength(1);
    expect(changedFiles[0].path).toBe("shared.ts");
    // Second fix's content builds on the first's output, not the stale original.
    expect(changedFiles[0].newContent).toBe("original + fix-for-first issue + fix-for-second issue");
  });

  it("returns no changed files when nothing in the batch is allowlist-eligible", async () => {
    const repo = fakeRepo({ "b.ts": "orig" });
    const client = new FakeLlmFixClient(() => ({ result: { applicable: true, newContent: "should never be called" }, usage: { inputTokens: 0, outputTokens: 0 } }));
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults, changedFiles } = await computeLlmFixesForPR([finding("security.missing-rls", "b.ts")], repo, client, budget);

    expect(fixResults).toHaveLength(0);
    expect(changedFiles).toHaveLength(0);
  });
});
