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

const { writeTestSuiteFix, writeCoverageTestFixes } = await import("./writeTestSuiteFix.js");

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

const successfulProposal = (path: string, content: string) =>
  new FakeTestWriterClient({ result: { applicable: true, testFilePath: path, testFileContent: content }, usage: { inputTokens: 1000, outputTokens: 200 } });

describe("writeTestSuiteFix", () => {
  beforeEach(() => {
    materializeRepoToDiskMock.mockReset().mockResolvedValue({ fileCount: 3 });
    installDependenciesMock.mockReset().mockResolvedValue({ ok: true, stdout: "", stderr: "" });
    runTestsMock.mockReset().mockResolvedValue({ ok: true, stdout: "1 passing", stderr: "" });
  });

  it("skips without doing any work when there's no unit/integration test-coverage finding", async () => {
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1, "claude-opus-5");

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
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await writeTestSuiteFix([e2eFinding], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: "no unit/integration test-coverage finding to act on" });
  });

  it("skips without calling the client once the budget is exhausted", async () => {
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(0, "claude-opus-5");

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("fix budget") });
    expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
  });

  it("skips with a clear reason when dependency install fails", async () => {
    installDependenciesMock.mockResolvedValue({ ok: false, stdout: "", stderr: "", error: "npm install exited 1" });
    const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("npm install exited 1") });
    expect(client.calls).toHaveLength(0);
  });

  it("skips with the model's own reason when it declines", async () => {
    const client = new FakeTestWriterClient({
      result: { applicable: false, reason: "nothing here has meaningful logic to test yet" },
      usage: { inputTokens: 500, outputTokens: 50 },
    });
    const budget = new LlmFixBudget(1, "claude-opus-5");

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
    const client = successfulProposal("src/api/list.test.ts", "test content");
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFiles } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toEqual({
      checkId: "functional.missing-test-coverage",
      findingId: "functional.missing-test-coverage:no-tests:npm",
      files: ["src/api/list.test.ts"],
      applied: true,
      skipped: false,
      costUsd: expect.any(Number),
    });
    expect(changedFiles).toEqual([{ path: "src/api/list.test.ts", newContent: "test content" }]);
    expect(runTestsMock).toHaveBeenCalledWith(expect.any(String), "npm");
  });

  it("declines and does not apply the fix when the generated test fails to actually pass", async () => {
    runTestsMock.mockResolvedValue({ ok: false, stdout: "1 failing", stderr: "AssertionError: expected 1 to be 2", error: undefined });
    const client = successfulProposal("src/api/list.test.ts", "a vacuous or broken test");
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFiles } = await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(fixResult).toMatchObject({ applied: false, skipped: true });
    expect(fixResult.reason).toContain("didn't pass when actually run");
    expect(changedFiles).toEqual([]);
  });

  it("cleans up its temp directory after a successful run", async () => {
    const client = successfulProposal("src/api/list.test.ts", "test content");
    const budget = new LlmFixBudget(1, "claude-opus-5");

    let capturedDir: string | undefined;
    installDependenciesMock.mockImplementation(async (dir: string) => {
      capturedDir = dir;
      return { ok: true, stdout: "", stderr: "" };
    });

    await writeTestSuiteFix([noTestsFinding("npm")], fakeRepo(), client, budget);

    expect(capturedDir).toBeDefined();
    expect(await exists(capturedDir!)).toBe(false);
  });

  it("passes the pip ecosystem through correctly when requirements.txt already mentions pytest", async () => {
    const repo = fakeRepo({
      packageJson: {},
      async readFile(path: string) {
        return path === "requirements.txt" ? "flask\npytest\n" : undefined;
      },
    });
    const client = successfulProposal("test_app.py", "def test_x(): assert True");
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult, changedFiles } = await writeTestSuiteFix([noTestsFinding("pip")], repo, client, budget);

    expect(fixResult.applied).toBe(true);
    expect(changedFiles).toEqual([{ path: "test_app.py", newContent: "def test_x(): assert True" }]);
    expect(installDependenciesMock).toHaveBeenCalledWith(expect.any(String), "pip");
    expect(runTestsMock).toHaveBeenCalledWith(expect.any(String), "pip");
  });

  it("detects a maven test framework via mavenAllCoordinates", async () => {
    const repo = fakeRepo({ packageJson: {}, mavenAllCoordinates: new Set(["org.springframework.boot:spring-boot-starter-test"]) });
    const client = successfulProposal("src/test/java/com/acme/AppTest.java", "class AppTest {}");
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResult } = await writeTestSuiteFix([noTestsFinding("maven")], repo, client, budget);

    expect(fixResult.applied).toBe(true);
  });

  describe("adding a missing test framework", () => {
    it("adds vitest + a test script to package.json when npm has no framework and no existing test script", async () => {
      const repo = fakeRepo({
        packageJson: { name: "app" },
        async readFile(path: string) {
          return path === "package.json" ? JSON.stringify({ name: "app" }) : undefined;
        },
      });
      const client = successfulProposal("src/api/list.test.ts", "test content");
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult, changedFiles } = await writeTestSuiteFix([noTestsFinding("npm")], repo, client, budget);

      expect(fixResult.applied).toBe(true);
      expect(fixResult.files).toEqual(["package.json", "src/api/list.test.ts"]);
      const pkgChange = changedFiles.find((f) => f.path === "package.json");
      const pkg = JSON.parse(pkgChange!.newContent);
      expect(pkg.devDependencies.vitest).toBeDefined();
      expect(pkg.scripts.test).toBe("vitest run");
    });

    it("declines npm when a test script already exists, rather than overwriting it", async () => {
      const repo = fakeRepo({
        packageJson: { name: "app" },
        async readFile(path: string) {
          return path === "package.json" ? JSON.stringify({ name: "app", scripts: { test: "echo \"no tests\" && exit 1" } }) : undefined;
        },
      });
      const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], repo, client, budget);

      expect(fixResult).toMatchObject({ applied: false, skipped: true, declineNeedsHumanInput: true, reason: expect.stringContaining('"test" script already exists') });
      expect(client.calls).toHaveLength(0);
      expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
    });

    it("declines npm when there's no package.json at all", async () => {
      const repo = fakeRepo({ packageJson: {} });
      const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult } = await writeTestSuiteFix([noTestsFinding("npm")], repo, client, budget);

      expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no package.json") });
    });

    it("adds pytest to requirements.txt when pip has no framework yet", async () => {
      const repo = fakeRepo({
        packageJson: {},
        async readFile(path: string) {
          return path === "requirements.txt" ? "flask\n" : undefined;
        },
      });
      const client = successfulProposal("test_app.py", "def test_x(): assert True");
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult, changedFiles } = await writeTestSuiteFix([noTestsFinding("pip")], repo, client, budget);

      expect(fixResult.applied).toBe(true);
      const reqChange = changedFiles.find((f) => f.path === "requirements.txt");
      expect(reqChange?.newContent).toBe("flask\npytest>=8.0.0\n");
    });

    it("declines pip when there's no requirements.txt at all", async () => {
      const repo = fakeRepo({ packageJson: {} });
      const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult } = await writeTestSuiteFix([noTestsFinding("pip")], repo, client, budget);

      expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no requirements.txt") });
    });

    it("adds spring-boot-starter-test to pom.xml for an already-Spring-Boot project with no test framework", async () => {
      const repo = fakeRepo({
        packageJson: {},
        mavenAllCoordinates: new Set(["org.springframework.boot:spring-boot-starter-web", "org.springframework.boot:spring-boot-starter-parent"]),
        async readFile(path: string) {
          return path === "pom.xml" ? "<project>\n  <dependencies>\n    <dependency><groupId>x</groupId></dependency>\n  </dependencies>\n</project>\n" : undefined;
        },
      });
      const client = successfulProposal("src/test/java/com/acme/AppTest.java", "class AppTest {}");
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult, changedFiles } = await writeTestSuiteFix([noTestsFinding("maven")], repo, client, budget);

      expect(fixResult.applied).toBe(true);
      const pomChange = changedFiles.find((f) => f.path === "pom.xml");
      expect(pomChange?.newContent).toContain("spring-boot-starter-test");
      expect(pomChange?.newContent).not.toContain("<version>"); // version deliberately omitted — managed by the Spring Boot parent
    });

    it("declines maven for a non-Spring-Boot project without guessing at surefire/JUnit wiring", async () => {
      const repo = fakeRepo({ packageJson: {}, mavenAllCoordinates: new Set(["org.apache.commons:commons-lang3"]) });
      const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult } = await writeTestSuiteFix([noTestsFinding("maven")], repo, client, budget);

      expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("isn't a Spring Boot project") });
      expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
    });

    it("declines maven Spring Boot when pom.xml has no <dependencies> block to insert into", async () => {
      const repo = fakeRepo({
        packageJson: {},
        mavenAllCoordinates: new Set(["org.springframework.boot:spring-boot-starter-parent"]),
        async readFile(path: string) {
          return path === "pom.xml" ? "<project>\n  <dependencyManagement></dependencyManagement>\n</project>\n" : undefined;
        },
      });
      const client = new FakeTestWriterClient({ result: undefined, usage: { inputTokens: 0, outputTokens: 0 } });
      const budget = new LlmFixBudget(1, "claude-opus-5");

      const { fixResult } = await writeTestSuiteFix([noTestsFinding("maven")], repo, client, budget);

      expect(fixResult).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no <dependencies> block") });
    });
  });
});

function coverageFinding(path: string, overrides: Partial<Finding> = {}): Finding {
  return {
    id: `functional.coverage-report-analysis:flagged-untested:${path}`,
    checkId: "functional.coverage-report-analysis",
    domain: "functional",
    title: "Untested file also flagged by another check",
    detail: `${path} has 0% line coverage per the uploaded coverage report.`,
    severity: 8,
    confidence: 0.6,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "Add a test covering this file before shipping.", fixAvailable: false },
    locator: { file: path },
    ...overrides,
  };
}

/** Returns queued responses in call order, unlike FakeTestWriterClient which always returns the same one — needed to give different files different outcomes within one batch. */
class QueuedTestWriterClient implements TestWriterClient {
  calls: unknown[] = [];
  constructor(private readonly responses: ProposeTestFileOutput[]) {}
  async proposeTestFile(input: unknown): Promise<ProposeTestFileOutput> {
    this.calls.push(input);
    const next = this.responses.shift();
    if (!next) throw new Error("QueuedTestWriterClient: no more queued responses");
    return next;
  }
}

describe("writeCoverageTestFixes", () => {
  beforeEach(() => {
    materializeRepoToDiskMock.mockReset().mockResolvedValue({ fileCount: 3 });
    installDependenciesMock.mockReset().mockResolvedValue({ ok: true, stdout: "", stderr: "" });
    runTestsMock.mockReset().mockResolvedValue({ ok: true, stdout: "1 passing", stderr: "" });
  });

  it("does nothing when there are no coverage-report-analysis findings with a file locator", async () => {
    const client = new QueuedTestWriterClient([]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const rollupFinding = coverageFinding("unused", { id: "functional.coverage-report-analysis:rollup", locator: undefined });
    const { fixResults, changedFiles } = await writeCoverageTestFixes([rollupFinding], fakeRepo(), client, budget);

    expect(fixResults).toEqual([]);
    expect(changedFiles).toEqual([]);
    expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
  });

  it("writes and verifies a test targeting the specific file the finding names", async () => {
    const repo = fakeRepo({ async readFile(path: string) { return path === "src/api/list.ts" ? "export function list() {}" : undefined; } });
    const client = new QueuedTestWriterClient([
      { result: { applicable: true, testFilePath: "src/api/list.test.ts", testFileContent: "test for list()" }, usage: { inputTokens: 500, outputTokens: 100 } },
    ]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults, changedFiles } = await writeCoverageTestFixes([coverageFinding("src/api/list.ts")], repo, client, budget);

    expect(fixResults).toEqual([
      {
        checkId: "functional.coverage-report-analysis",
        findingId: "functional.coverage-report-analysis:flagged-untested:src/api/list.ts",
        files: ["src/api/list.test.ts"],
        applied: true,
        skipped: false,
        costUsd: expect.any(Number),
      },
    ]);
    expect(changedFiles).toEqual([{ path: "src/api/list.test.ts", newContent: "test for list()" }]);
    expect(client.calls[0]).toMatchObject({ targetFilePath: "src/api/list.ts", targetFileContent: "export function list() {}" });
    expect(runTestsMock).toHaveBeenCalledTimes(1);
  });

  it("writes multiple test files in ONE shared install+test-run cycle, not one per finding", async () => {
    const repo = fakeRepo({
      async readFile(path: string) {
        if (path === "src/a.ts") return "a";
        if (path === "src/b.ts") return "b";
        return undefined;
      },
    });
    const client = new QueuedTestWriterClient([
      { result: { applicable: true, testFilePath: "src/a.test.ts", testFileContent: "test a" }, usage: { inputTokens: 100, outputTokens: 50 } },
      { result: { applicable: true, testFilePath: "src/b.test.ts", testFileContent: "test b" }, usage: { inputTokens: 100, outputTokens: 50 } },
    ]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults, changedFiles } = await writeCoverageTestFixes([coverageFinding("src/a.ts"), coverageFinding("src/b.ts")], repo, client, budget);

    expect(fixResults.filter((r) => r.applied)).toHaveLength(2);
    expect(changedFiles).toEqual([
      { path: "src/a.test.ts", newContent: "test a" },
      { path: "src/b.test.ts", newContent: "test b" },
    ]);
    expect(installDependenciesMock).toHaveBeenCalledTimes(1);
    expect(runTestsMock).toHaveBeenCalledTimes(1);
  });

  it("caps how many findings it attempts per PR", async () => {
    const paths = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"];
    const repo = fakeRepo({ async readFile(path: string) { return paths.includes(path) ? "x" : undefined; } });
    const client = new QueuedTestWriterClient(
      paths.slice(0, 3).map((p) => ({ result: { applicable: true, testFilePath: `${p}.test.ts`, testFileContent: "x" }, usage: { inputTokens: 10, outputTokens: 5 } })),
    );
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults } = await writeCoverageTestFixes(paths.map((p) => coverageFinding(p)), repo, client, budget);

    expect(fixResults).toHaveLength(3);
    expect(client.calls).toHaveLength(3);
  });

  it("only processes one ecosystem per call — a Python file among npm candidates isn't attempted this pass", async () => {
    const repo = fakeRepo({
      async readFile(path: string) {
        if (path === "src/a.ts") return "a";
        if (path === "app.py") return "b";
        return undefined;
      },
    });
    const client = new QueuedTestWriterClient([
      { result: { applicable: true, testFilePath: "src/a.test.ts", testFileContent: "test a" }, usage: { inputTokens: 100, outputTokens: 50 } },
    ]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults } = await writeCoverageTestFixes([coverageFinding("src/a.ts"), coverageFinding("app.py")], repo, client, budget);

    expect(fixResults).toHaveLength(1);
    expect(fixResults[0].findingId).toContain("src/a.ts");
    expect(installDependenciesMock).toHaveBeenCalledWith(expect.any(String), "npm");
  });

  it("declines every finding attempted this pass when the framework check itself fails", async () => {
    const repo = fakeRepo({
      packageJson: { name: "app" },
      async readFile(path: string) {
        return path === "package.json" ? JSON.stringify({ name: "app", scripts: { test: "exit 1" } }) : "x";
      },
    });
    const client = new QueuedTestWriterClient([]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults } = await writeCoverageTestFixes([coverageFinding("src/a.ts")], repo, client, budget);

    expect(fixResults).toEqual([
      expect.objectContaining({ applied: false, skipped: true, declineNeedsHumanInput: true, reason: expect.stringContaining('"test" script already exists') }),
    ]);
    expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
  });

  it("declines without doing any work once the budget is already exhausted", async () => {
    const client = new QueuedTestWriterClient([]);
    const budget = new LlmFixBudget(0, "claude-opus-5");

    const { fixResults } = await writeCoverageTestFixes([coverageFinding("src/a.ts")], fakeRepo(), client, budget);

    expect(fixResults).toEqual([expect.objectContaining({ applied: false, skipped: true, reason: expect.stringContaining("fix budget") })]);
    expect(materializeRepoToDiskMock).not.toHaveBeenCalled();
  });

  it("declines a finding whose named file no longer exists, without failing the rest of the batch", async () => {
    const repo = fakeRepo({ async readFile(path: string) { return path === "src/b.ts" ? "b" : undefined; } });
    const client = new QueuedTestWriterClient([
      { result: { applicable: true, testFilePath: "src/b.test.ts", testFileContent: "test b" }, usage: { inputTokens: 100, outputTokens: 50 } },
    ]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults, changedFiles } = await writeCoverageTestFixes([coverageFinding("src/a.ts"), coverageFinding("src/b.ts")], repo, client, budget);

    const aResult = fixResults.find((r) => r.findingId?.endsWith("src/a.ts"));
    const bResult = fixResults.find((r) => r.findingId?.endsWith("src/b.ts"));
    expect(aResult).toMatchObject({ applied: false, skipped: true, reason: "src/a.ts not found" });
    expect(bResult).toMatchObject({ applied: true, files: ["src/b.test.ts"] });
    expect(changedFiles).toEqual([{ path: "src/b.test.ts", newContent: "test b" }]);
  });

  it("declines every proposed file in the batch together when the shared test run fails", async () => {
    runTestsMock.mockResolvedValue({ ok: false, stdout: "1 failing", stderr: "AssertionError", error: undefined });
    const repo = fakeRepo({
      async readFile(path: string) {
        if (path === "src/a.ts") return "a";
        if (path === "src/b.ts") return "b";
        return undefined;
      },
    });
    const client = new QueuedTestWriterClient([
      { result: { applicable: true, testFilePath: "src/a.test.ts", testFileContent: "test a" }, usage: { inputTokens: 100, outputTokens: 50 } },
      { result: { applicable: true, testFilePath: "src/b.test.ts", testFileContent: "test b" }, usage: { inputTokens: 100, outputTokens: 50 } },
    ]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults, changedFiles } = await writeCoverageTestFixes([coverageFinding("src/a.ts"), coverageFinding("src/b.ts")], repo, client, budget);

    expect(fixResults).toHaveLength(2);
    for (const r of fixResults) {
      expect(r).toMatchObject({ applied: false, skipped: true });
      expect(r.reason).toContain("didn't pass when actually run");
    }
    expect(changedFiles).toEqual([]);
  });

  it("declines a finding the model itself declined, and still includes it in the batch's decline list", async () => {
    const repo = fakeRepo({ async readFile() { return "x"; } });
    const client = new QueuedTestWriterClient([
      { result: { applicable: false, reason: "this file has no meaningful logic to test" }, usage: { inputTokens: 200, outputTokens: 20 } },
    ]);
    const budget = new LlmFixBudget(1, "claude-opus-5");

    const { fixResults } = await writeCoverageTestFixes([coverageFinding("src/a.ts")], repo, client, budget);

    expect(fixResults).toEqual([
      expect.objectContaining({ applied: false, skipped: true, declineNeedsHumanInput: true, reason: "this file has no meaningful logic to test" }),
    ]);
  });
});
