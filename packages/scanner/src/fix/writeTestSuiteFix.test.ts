import { describe, it, expect, vi, beforeEach } from "vitest";
import { access } from "node:fs/promises";
import type { Finding, RepoHandle } from "@readiness/core";
import type { TestWriterClient, ProposeTestFileOutput } from "./llmFixClient.js";
import { LlmFixBudget } from "./llmCost.js";

const materializeRepoToDiskMock = vi.fn();
vi.mock("../repo/materializeRepoToDisk.js", () => ({ materializeRepoToDisk: materializeRepoToDiskMock }));

const installDependenciesMock = vi.fn();
const runTestsMock = vi.fn();
vi.mock("./runTestSuite.js", () => ({ installDependencies: installDependenciesMock, runTests: runTestsMock }));

const { writeTestSuiteFix } = await import("./writeTestSuiteFix.js");

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function fakeRepo(overrides: Partial<RepoHandle> = {}): RepoHandle {
  return {
    rootDir: "acme/widgets",
    async readFile() {
      return undefined;
    },
    async glob() {
      return [];
    },
    packageJson: { devDependencies: { vitest: "^2.0.0" } },
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    ...overrides,
  };
}

function noTestsFinding(ecosystem: string): Finding {
  return {
    id: `functional.missing-test-coverage:no-tests:${ecosystem}`,
    checkId: "functional.missing-test-coverage",
    domain: "functional",
    title: "No automated tests found",
    detail: `No test files matching common ${ecosystem} conventions were found in this repo.`,
    severity: 8,
    confidence: 0.85,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "Add a unit/integration test suite.", fixAvailable: false },
  };
}

class FakeTestWriterClient implements TestWriterClient {
  calls: unknown[] = [];
  constructor(private readonly response: ProposeTestFileOutput) {}
  async proposeTestFile(input: unknown): Promise<ProposeTestFileOutput> {
    this.calls.push(input);
    return this.response;
  }
}

describe("writeTestSuiteFix", () => {
  beforeEach(() => {
    materializeRepoToDiskMock.mockReset().mockResolvedValue({ fileCount: 3 });
    installDependenciesMock.mockReset().mockResolvedValue({ ok: true, stdout: "", stderr: "" });
    runTestsMock.mockReset().mockResolvedValue({ ok: true, stdout: "1 passing", stderr: "" });
  });

  it("skips without doing any work when there's no unit/integration test-coverage finding", async () => {
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1);

    const { fixResult } = await writeTestSuiteFix([], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "no unit/integration test-coverage finding to act on" });
    expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
  });

  it("skips the e2e finding variant — not automated yet", async () => {
    const e2eFinding: Finding = {
      id: "functional.missing-test-coverage:no-e2e:npm",
      checkId: "functional.missing-test-coverage",
      domain: "functional",
      title: "No browser/e2e automation tests found",
      detail: "x",
      severity: 4,
      confidence: 0.85,
      applicability: 1,
      remediationTier: "yellow",
      remediation: { summary: "x", fixAvailable: false },
    };
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1);

    const { fixResult } = await writeTestSuiteFix([e2eFinding], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "no unit/integration test-coverage finding to act on" });
  });

  it("skips without materializing anything when no test framework dependency is present", async () => {
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1);
    const repo = fakeRepo({ packageJson: { devDependencies: {} } });

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no test framework dependency") });
    expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
  });

  it("skips without calling the client once the budget is exhausted", async () => {
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(0);

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("fix budget") });
    expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
  });

  it("skips with a clear reason when dependency install fails", async () => {
    installDependenciesMock.mockResolvedValue({ ok: false, stdout: "", stderr: "", error: "npm install exited 1" });
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1);

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("npm install exited 1") });
    expect(client.calls).toHaveLength(0);
  });

  it("skips with the model's own reason when it declines", async () => {
    const client = new FakeTestWriterClient({
      result: { applicable: false, reason: "nothing here has meaningful logic to test yet" },
      usage: { inputTokens: 500, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1);

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({
      applied: false,
      skipped: true,
      reason: "nothing here has meaningful logic to test yet",
      declineNeedsHumanInput: true,
    });
    expect(budget.totalSpent).toBeGreaterThan(0);
  });

  it("writes the proposed test file to real disk and verifies it by actually running the suite", async () => {
    const client = new FakeTestWriterClient({
      result: { applicable: true, testFilePath: "src/api/list.test.ts", testFileContent: "test content" },
      usage: { inputTokens: 1000, outputTokens: 200 },
    });
    const budget = new LlmFixBudget(1);

    const { fixResult, changedFile } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toEqual({
      checkId: "functional.missing-test-coverage",
      findingId: "functional.missing-test-coverage:no-tests:npm",
      files: ["src/api/list.test.ts"],
      applied: true,
      skipped: false,
    });
    expect(changedFile).toEqual({ path: "src/api/list.test.ts", newContent: "test content" });
    expect(runTestsMock).toHaveBeenCalledWith(expect.any(String), "npm");
  });

  it("declines and does not apply the fix when the generated test fails to actually pass", async () => {
    runTestsMock.mockResolvedValue({ ok: false, stdout: "1 failing", stderr: "AssertionError: expected 1 to be 2", error: undefined });
    const client = new FakeTestWriterClient({
      result: { applicable: true, testFilePath: "src/api/list.test.ts", testFileContent: "a vacuous or broken test" },
      usage: { inputTokens: 1000, outputTokens: 200 },
    });
    const budget = new LlmFixBudget(1);

    const { fixResult, changedFile } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true });
    expect(fixResult.reason).toContain("didn't pass when actually run");
    expect(changedFile).toBeUndefined();
  });

  it("cleans up its temp directory after a successful run", async () => {
    const client = new FakeTestWriterClient({
      result: { applicable: true, testFilePath: "src/api/list.test.ts", testFileContent: "test content" },
      usage: { inputTokens: 1000, outputTokens: 200 },
    });
    const budget = new LlmFixBudget(1);

    let capturedDir: string | undefined;
    installDependenciesMock.mockImplementation(async (dir: string) => {
      capturedDir = dir;
      return { ok: true, stdout: "", stderr: "" };
    });

    await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(capturedDir).toBeDefined();
    expect(await exists(capturedDir!)).toBe(false);
  });

  it("passes the pip ecosystem through correctly when requirements.txt mentions pytest", async () => {
    const repo = fakeRepo({
      packageJson: {},
      async readFile(path: string) {
        return path === "requirements.txt" ? "flask\npytest\n" : undefined;
      },
    });
    const client = new FakeTestWriterClient({
      result: { applicable: true, testFilePath: "test_app.py", testFileContent: "def test_x(): assert True" },
      usage: { inputTokens: 500, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1);

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("pip")], repo, client, budget);

    expect(fixResult.applied).toBe(true);
    expect(installDependenciesMock).toHaveBeenCalledWith(expect.any(String), "pip");
    expect(runTestsMock).toHaveBeenCalledWith(expect.any(String), "pip");
  });

  it("skips pip without a test framework when requirements.txt doesn't mention pytest", async () => {
    const repo = fakeRepo({
      packageJson: {},
      async readFile(path: string) {
        return path === "requirements.txt" ? "flask\n" : undefined;
      },
    });
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1);

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("pip")], repo, client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no test framework dependency") });
  });

  it("detects a maven test framework via mavenAllCoordinates", async () => {
    const repo = fakeRepo({ packageJson: {}, mavenAllCoordinates: new Set(["org.springframework.boot:spring-boot-starter-test"]) });
    const client = new FakeTestWriterClient({
      result: { applicable: true, testFilePath: "src/test/java/com/acme/AppTest.java", testFileContent: "class AppTest {}" },
      usage: { inputTokens: 500, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1);

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("maven")], repo, client, budget);

    expect(fixResult.applied).toBe(true);
  });
});
