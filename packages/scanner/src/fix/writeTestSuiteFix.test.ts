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
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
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
