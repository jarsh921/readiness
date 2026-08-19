import { describe, it, expect } from "vitest";
import type { Finding, RepoHandle } from "@readiness/core";
import type { LlmFixClient, GenerateFixInput, GenerateFixOutput } from "./llmFixClient.js";
import { LlmFixBudget } from "./llmCost.js";
import { generateLlmFix } from "./generateLlmFix.js";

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

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "reliability.n-plus-one-query:test",
    checkId: "reliability.n-plus-one-query",
    domain: "reliability",
    title: "N+1 query in a loop",
    detail: "A per-item DB call runs inside a loop.",
    severity: 6,
    confidence: 0.8,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "Batch the query.", fixAvailable: false, guidance: "Replace the per-item call with one findMany(...)." },
    locator: { file: "src/api/list.ts", line: 12 },
    ...overrides,
  };
}

class FakeLlmFixClient implements LlmFixClient {
  calls: GenerateFixInput[] = [];
  constructor(private readonly response: GenerateFixOutput) {}
  async generateFix(input: GenerateFixInput): Promise<GenerateFixOutput> {
    this.calls.push(input);
    return this.response;
  }
}

describe("generateLlmFix", () => {
  it("applies a fix when the model returns an applicable result", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "for (const id of ids) { await db.find(id); }" });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "const items = await db.findMany({ where: { id: { in: ids } } });" },
      usage: { inputTokens: 1000, outputTokens: 200 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFile } = await generateLlmFix(finding(), repo, client, budget);

    expect(fixResult).toEqual({
      checkId: "reliability.n-plus-one-query",
      findingId: "reliability.n-plus-one-query:test",
      files: ["src/api/list.ts"],
      applied: true,
      skipped: false,
      costUsd: expect.any(Number),
    });
    expect(changedFile).toEqual({ path: "src/api/list.ts", newContent: "const items = await db.findMany({ where: { id: { in: ids } } });" });
    expect(budget.totalSpent).toBeGreaterThan(0);
    expect(fixResult.costUsd).toBeGreaterThan(0);
  });

  it("passes the budget's remaining headroom to the client, not just a spent/unspent boolean", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "for (const id of ids) { await db.find(id); }" });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "fixed" },
      usage: { inputTokens: 1000, outputTokens: 200 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");
    budget.record({ inputTokens: 100_000, outputTokens: 0 }); // $0.50 already spent by an earlier finding in this PR

    await generateLlmFix(finding(), repo, client, budget);

    expect(client.calls[0].remainingBudgetUsd).toBeCloseTo(0.5, 6);
  });

  it("skips with the model's own reason when applicable is false", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "for (const id of ids) { await db.find(id); }" });
    const client = new FakeLlmFixClient({
      result: { applicable: false, reason: "needs the actual ORM's batch API, not shown here" },
      usage: { inputTokens: 500, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFile } = await generateLlmFix(finding(), repo, client, budget);

    expect(fixResult).toMatchObject({
      applied: false,
      skipped: true,
      reason: "needs the actual ORM's batch API, not shown here",
      declineNeedsHumanInput: true,
    });
    expect(changedFile).toBeUndefined();
  });

  it("skips without calling the client when there's no file locator", async () => {
    const repo = fakeRepo({});
    const client = new FakeLlmFixClient({ result: { applicable: true, newContent: "x" }, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await generateLlmFix(finding({ locator: undefined }), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "no file locator available for an automated fix" });
    expect(client.calls).toHaveLength(0);
  });

  it("skips without calling the client when the locator file doesn't exist in the repo", async () => {
    const repo = fakeRepo({});
    const client = new FakeLlmFixClient({ result: { applicable: true, newContent: "x" }, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await generateLlmFix(finding(), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "src/api/list.ts not found" });
    expect(client.calls).toHaveLength(0);
  });

  it("skips without calling the client when the file is too large", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "x".repeat(20_000) });
    const client = new FakeLlmFixClient({ result: { applicable: true, newContent: "x" }, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await generateLlmFix(finding(), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "src/api/list.ts is too large for an automatic fix — edit manually" });
    expect(client.calls).toHaveLength(0);
  });

  it("skips without calling the client once the budget is exhausted", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "for (const id of ids) { await db.find(id); }" });
    const client = new FakeLlmFixClient({ result: { applicable: true, newContent: "x" }, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(0, "claude-opus-5"); // starts exhausted: hasBudget() is `spent < ceiling`, 0 < 0 is false

    const { fixResult } = await generateLlmFix(finding(), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "fix budget for this PR reached — remaining findings left for manual review" });
    expect(client.calls).toHaveLength(0);
  });

  it("treats a refused/unparseable response as a skip and still records its cost", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "for (const id of ids) { await db.find(id); }" });
    const client = new FakeLlmFixClient({ result: undefined, usage: { inputTokens: 800, outputTokens: 0 } });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await generateLlmFix(finding(), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "model declined or returned an unusable response" });
    expect(budget.totalSpent).toBeGreaterThan(0);
  });

  it("treats an applicable response with no real change as a skip, not an applied fix", async () => {
    const original = "for (const id of ids) { await db.find(id); }";
    const repo = fakeRepo({ "src/api/list.ts": original });
    const client = new FakeLlmFixClient({ result: { applicable: true, newContent: original }, usage: { inputTokens: 500, outputTokens: 100 } });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFile } = await generateLlmFix(finding(), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "model reported a fix but returned no usable change" });
    expect(changedFile).toBeUndefined();
  });

  it("sees an earlier fix in the same batch instead of the stale repo content", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "original content" });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "fixed again" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");
    const priorChangedFiles = [{ path: "src/api/list.ts", newContent: "already fixed by an earlier finding this batch" }];

    await generateLlmFix(finding(), repo, client, budget, priorChangedFiles);

    expect(client.calls[0].fileContent).toBe("already fixed by an earlier finding this batch");
    // Also passed through as-is so the client's own read_file tool sees it
    // too, not just the pre-fetched initial prompt content — a locator-less
    // finding that calls read_file itself needs this same protection.
    expect(client.calls[0].changedFiles).toBe(priorChangedFiles);
  });

  it("passes additionalContext through to the client — the reply-triggered-retry path", async () => {
    const repo = fakeRepo({ "src/api/list.ts": "for (const id of ids) { await db.find(id); }" });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "fixed using the answer" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    await generateLlmFix(finding(), repo, client, budget, [], "the ORM is Prisma, its batch API is findMany");

    expect(client.calls[0].additionalContext).toBe("the ORM is Prisma, its batch API is findMany");
  });

  function locatorLessFinding(overrides: Partial<Finding> = {}): Finding {
    return finding({
      id: "functional.broken-links:test",
      checkId: "functional.broken-links",
      title: "Broken internal link",
      detail: "A link to /reports returns a 404.",
      locator: { url: "https://example.com/dashboard", selector: undefined },
      ...overrides,
    });
  }

  it("locator-less finding: calls the client with no filePath/fileContent but with the locator's url/selector", async () => {
    const repo = fakeRepo({ "app/dashboard/page.tsx": "export default function Page() { return <a href=\"/reports\">Reports</a>; }" });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "fixed", filePath: "app/dashboard/page.tsx" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    await generateLlmFix(locatorLessFinding({ locator: { url: "https://example.com/dashboard", selector: ".nav a" } }), repo, client, budget);

    expect(client.calls[0].filePath).toBeUndefined();
    expect(client.calls[0].fileContent).toBeUndefined();
    expect(client.calls[0].locatorUrl).toBe("https://example.com/dashboard");
    expect(client.calls[0].locatorSelector).toBe(".nav a");
  });

  it("locator-less finding: applies the fix to the file the model reports it found and edited", async () => {
    const repo = fakeRepo({ "app/dashboard/page.tsx": "export default function Page() { return <a href=\"/reports\">Reports</a>; }" });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "export default function Page() { return <a href=\"/analytics\">Reports</a>; }", filePath: "app/dashboard/page.tsx" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFile } = await generateLlmFix(locatorLessFinding(), repo, client, budget);

    expect(fixResult).toEqual({
      checkId: "functional.broken-links",
      findingId: "functional.broken-links:test",
      files: ["app/dashboard/page.tsx"],
      applied: true,
      skipped: false,
      costUsd: expect.any(Number),
    });
    expect(changedFile).toEqual({ path: "app/dashboard/page.tsx", newContent: "export default function Page() { return <a href=\"/analytics\">Reports</a>; }" });
  });

  it("locator-less finding: a decline (e.g. couldn't identify the file) is question-worthy, same as a known-file decline", async () => {
    const repo = fakeRepo({});
    const client = new FakeLlmFixClient({
      result: { applicable: false, reason: "Which file renders the page at https://example.com/dashboard?" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await generateLlmFix(locatorLessFinding(), repo, client, budget);

    expect(fixResult).toMatchObject({
      applied: false,
      skipped: true,
      reason: "Which file renders the page at https://example.com/dashboard?",
      declineNeedsHumanInput: true,
    });
  });

  it("locator-less finding: skips (not applies) if the model claims applicable:true but never says which file it edited", async () => {
    const repo = fakeRepo({});
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "fixed", filePath: undefined },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFile } = await generateLlmFix(locatorLessFinding(), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "model reported a fix but didn't say which file it edited" });
    expect(changedFile).toBeUndefined();
  });

  it("locator-less finding: skips if the model reports a filePath that doesn't actually exist in the repo (hallucination guard)", async () => {
    const repo = fakeRepo({}); // empty — nothing exists
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "fixed", filePath: "app/made-up/page.tsx" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFile } = await generateLlmFix(locatorLessFinding(), repo, client, budget);

    expect(fixResult).toMatchObject({
      applied: false,
      skipped: true,
      reason: "model proposed editing app/made-up/page.tsx, but that file wasn't found in the repo",
    });
    expect(changedFile).toBeUndefined();
  });

  it("locator-less finding: treats a no-op newContent (matching the file the model itself read) as a skip", async () => {
    const original = "export default function Page() { return <a href=\"/reports\">Reports</a>; }";
    const repo = fakeRepo({ "app/dashboard/page.tsx": original });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: original, filePath: "app/dashboard/page.tsx" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFile } = await generateLlmFix(locatorLessFinding(), repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "model reported a fix but returned no usable change" });
    expect(changedFile).toBeUndefined();
  });

  it("security.cors-misconfig also goes through the locator-less exploration path (no file locator, url only)", async () => {
    const repo = fakeRepo({ "app/api/tasks/route.ts": "export function GET() { /* reflects Origin */ }" });
    const client = new FakeLlmFixClient({
      result: { applicable: true, newContent: "export function GET() { /* explicit allowlist */ }", filePath: "app/api/tasks/route.ts" },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");
    const corsFinding = finding({
      id: "security.cors-misconfig:test",
      checkId: "security.cors-misconfig",
      title: "CORS reflects arbitrary origin with credentials allowed",
      detail: "/api/tasks reflected an unrecognized Origin header back verbatim while also setting Access-Control-Allow-Credentials: true.",
      locator: { url: "https://example.com/api/tasks" },
    });

    const { fixResult, changedFile } = await generateLlmFix(corsFinding, repo, client, budget);

    expect(client.calls[0].filePath).toBeUndefined();
    expect(client.calls[0].locatorUrl).toBe("https://example.com/api/tasks");
    expect(fixResult).toEqual({
      checkId: "security.cors-misconfig",
      findingId: "security.cors-misconfig:test",
      files: ["app/api/tasks/route.ts"],
      applied: true,
      skipped: false,
      costUsd: expect.any(Number),
    });
    expect(changedFile).toEqual({ path: "app/api/tasks/route.ts", newContent: "export function GET() { /* explicit allowlist */ }" });
  });
});
