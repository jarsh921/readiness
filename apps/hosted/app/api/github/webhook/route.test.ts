import { createHmac } from "node:crypto";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import type { Finding } from "@readiness/core";

const mintInstallationTokenMock = vi.fn();
const readRepoFromGitHubMock = vi.fn();
const runScanMock = vi.fn();
const postCheckRunMock = vi.fn();
const postIssueCommentMock = vi.fn();
const addCommitToFixPRMock = vi.fn();
const generateLlmFixMock = vi.fn();
const githubApiRequestMock = vi.fn();

vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    mintInstallationToken: mintInstallationTokenMock,
    readRepoFromGitHub: readRepoFromGitHubMock,
    runScan: runScanMock,
    postCheckRun: postCheckRunMock,
    postIssueComment: postIssueCommentMock,
    addCommitToFixPR: addCommitToFixPRMock,
    generateLlmFix: generateLlmFixMock,
    githubApiRequest: githubApiRequestMock,
  };
});

const getPreviousScanMock = vi.fn();
const recordScanMock = vi.fn();
vi.mock("../../../lib/scans.js", () => ({
  getPreviousScan: getPreviousScanMock,
  recordScan: recordScanMock,
}));

const getAccountMock = vi.fn();
const getAccountByGithubLoginMock = vi.fn();
vi.mock("../../../lib/accounts.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/accounts.js")>();
  return { ...actual, getAccount: getAccountMock, getAccountByGithubLogin: getAccountByGithubLoginMock };
});

const computeFixPRMock = vi.fn();
vi.mock("../../../lib/computeFixPR.js", () => ({ computeFixPR: computeFixPRMock }));

const getEntitlementMock = vi.fn();
const recordUsageMock = vi.fn();
vi.mock("../../../lib/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/entitlements.js")>();
  return { ...actual, getEntitlement: getEntitlementMock, recordUsage: recordUsageMock };
});

const findPendingQuestionsForPRMock = vi.fn();
const resolvePendingQuestionMock = vi.fn();
vi.mock("../../../lib/pendingQuestions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/pendingQuestions.js")>();
  return { ...actual, findPendingQuestionsForPR: findPendingQuestionsForPRMock, resolvePendingQuestion: resolvePendingQuestionMock };
});

// Real checkRateLimit is a module-level in-memory Map shared across every
// test in this file (same owner "acme" throughout) — mocked so one test's
// calls don't exhaust another's bucket.
const checkRateLimitMock = vi.fn();
vi.mock("../../../lib/rateLimit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/rateLimit.js")>();
  return { ...actual, checkRateLimit: checkRateLimitMock };
});

const SECRET = "test-webhook-secret-do-not-use-in-production";

beforeAll(() => {
  process.env.GITHUB_WEBHOOK_SECRET = SECRET;
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = "fake-key-not-used-since-mintInstallationToken-is-mocked";
  process.env.ANTHROPIC_API_KEY = "sk-ant-fake-not-used-since-generateLlmFix-is-mocked";
});

const { POST } = await import("./route.js");

function sign(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
}

function webhookRequest(event: string, payload: unknown): Request {
  const raw = JSON.stringify(payload);
  return new Request("https://example.com/api/github/webhook", {
    method: "POST",
    headers: { "x-github-event": event, "x-hub-signature-256": sign(raw) },
    body: raw,
  });
}

function finding(title: string, severity: number): Finding {
  return {
    id: `${title}:1`,
    checkId: "reliability.n-plus-one-query",
    domain: "reliability",
    title,
    detail: "x",
    severity: severity as Finding["severity"],
    confidence: 1,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "x", fixAvailable: false },
  };
}

const REPO = { name: "widgets", default_branch: "main", owner: { login: "acme" } };

const PENDING_QUESTION = {
  id: 1,
  accountId: 7,
  owner: "acme",
  repo: "widgets",
  prNumber: 3,
  findingId: "security.dependency-cves:xyz",
  commentId: 555,
  marker: "abcDEF123",
  createdAt: new Date("2026-08-01T00:00:00Z"),
};

const ACCOUNT = { id: 7, githubUserId: 999, githubLogin: "jarsh921" };

function issueCommentRequest(overrides: { body?: string; login?: string; userType?: string; action?: string; isPR?: boolean; installationId?: number | null }) {
  return webhookRequest("issue_comment", {
    action: overrides.action ?? "created",
    issue: { number: 3, pull_request: overrides.isPR === false ? undefined : {} },
    comment: { id: 999, body: overrides.body ?? "The ORM is Prisma.", user: { login: overrides.login ?? "jarsh921", type: overrides.userType } },
    repository: REPO,
    installation: overrides.installationId === null ? undefined : { id: overrides.installationId ?? 1 },
  });
}

describe("POST /api/github/webhook", () => {
  beforeEach(() => {
    mintInstallationTokenMock.mockReset().mockResolvedValue({ token: "ghs_test", expiresAt: "later" });
    readRepoFromGitHubMock.mockReset().mockResolvedValue({ repo: {}, warnings: [] });
    runScanMock.mockReset();
    postCheckRunMock.mockReset().mockResolvedValue({ checkRunUrl: "https://github.com/acme/widgets/runs/1" });
    getPreviousScanMock.mockReset().mockResolvedValue(undefined);
    recordScanMock.mockReset().mockResolvedValue(undefined);

    postIssueCommentMock.mockReset().mockResolvedValue({ commentId: 2, commentUrl: "url" });
    addCommitToFixPRMock.mockReset().mockResolvedValue({ commitSha: "new-sha" });
    generateLlmFixMock.mockReset();
    githubApiRequestMock.mockReset().mockResolvedValue({ head: { sha: "pr-head-sha" } });
    getAccountMock.mockReset().mockResolvedValue(ACCOUNT);
    getAccountByGithubLoginMock.mockReset().mockResolvedValue(ACCOUNT);
    getEntitlementMock.mockReset().mockResolvedValue({ tier: "pro", limits: { llm_fix: 15, agent_test: 15 }, used: { llm_fix: 1, agent_test: 0 }, remaining: { llm_fix: 14, agent_test: 15 } });
    recordUsageMock.mockReset().mockResolvedValue(undefined);
    findPendingQuestionsForPRMock.mockReset().mockResolvedValue([PENDING_QUESTION]);
    resolvePendingQuestionMock.mockReset().mockResolvedValue(undefined);
    checkRateLimitMock.mockReset().mockReturnValue({ allowed: true });
    computeFixPRMock.mockReset().mockResolvedValue({ opened: false, reused: false, filesChanged: [], llmFixesIncluded: false });
  });

  it("rejects a request with an invalid signature", async () => {
    const raw = JSON.stringify({ action: "opened" });
    const request = new Request("https://example.com/api/github/webhook", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": "sha256=not-real" },
      body: raw,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    expect(response.status).toBe(400);
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("no-ops on a pull_request action that isn't opened/synchronize/reopened", async () => {
    const request = webhookRequest("pull_request", {
      action: "closed",
      repository: REPO,
      pull_request: { head: { sha: "sha1" } },
      installation: { id: 1 },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();
    expect(data.skipped).toContain("closed");
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("no-ops on a push to a non-default branch", async () => {
    const request = webhookRequest("push", { ref: "refs/heads/feature-x", after: "sha1", repository: REPO, installation: { id: 1 } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();
    expect(data.skipped).toContain("non-default branch");
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("no-ops on an event type that isn't pull_request, push, or issue_comment", async () => {
    const request = webhookRequest("issues", { action: "opened" });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();
    expect(data.skipped).toContain("issues");
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("scans a pull_request opened event and posts a neutral check run", async () => {
    runScanMock.mockResolvedValue({ findings: [finding("N+1 query", 6)], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });

    const request = webhookRequest("pull_request", {
      action: "opened",
      repository: REPO,
      pull_request: { head: { sha: "pr-sha" } },
      installation: { id: 42 },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(mintInstallationTokenMock).toHaveBeenCalledWith(expect.objectContaining({ installationId: 42 }));
    expect(readRepoFromGitHubMock).toHaveBeenCalledWith("ghs_test", "acme", "widgets", "pr-sha");

    expect(postCheckRunMock).toHaveBeenCalledTimes(1);
    const checkRunArgs = postCheckRunMock.mock.calls[0][0];
    expect(checkRunArgs.headSha).toBe("pr-sha");
    expect(checkRunArgs.title).toMatch(/^Readiness: \d+%$/);
    expect(checkRunArgs.summary).toContain("First scan for this repo.");

    expect(recordScanMock).toHaveBeenCalledWith("acme", "widgets", "pr-sha", expect.any(Number), expect.objectContaining({ total: 1 }));
  });

  it("includes a delta against the previous scan when one exists", async () => {
    runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    getPreviousScanMock.mockResolvedValue({
      id: 1,
      owner: "acme",
      repo: "widgets",
      commitSha: "old-sha",
      readinessScore: 70,
      findingsSummary: { counts: { red: 0, yellow: 1, green: 0 }, total: 1, topFindings: [] },
      createdAt: new Date(),
    });

    const request = webhookRequest("push", { ref: "refs/heads/main", after: "new-sha", repository: REPO, installation: { id: 1 } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(request as any);

    const checkRunArgs = postCheckRunMock.mock.calls[0][0];
    // 0 findings now vs 1 before -> a clean scan should score 100, a real
    // improvement over the previous 70 — asserting the delta text reflects
    // real movement, not just that a delta exists.
    expect(checkRunArgs.summary).toMatch(/\+\d+ since last scan/);
  });

  describe("automatic AI-fix PR on push (subscribed accounts)", () => {
    function pushRequest() {
      return webhookRequest("push", { ref: "refs/heads/main", after: "new-sha", repository: REPO, installation: { id: 1 } });
    }

    beforeEach(() => {
      runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    });

    it("attempts an auto-fix PR for a subscribed account with quota remaining", async () => {
      computeFixPRMock.mockResolvedValue({ opened: true, reused: false, prUrl: "https://github.com/acme/widgets/pull/9", filesChanged: ["a.py"], llmFixesIncluded: true });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);

      expect(getAccountByGithubLoginMock).toHaveBeenCalledWith("acme");
      expect(computeFixPRMock).toHaveBeenCalledWith({ token: "ghs_test", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });
    });

    it("skips when no account is signed up for the repo owner", async () => {
      getAccountByGithubLoginMock.mockResolvedValue(undefined);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("skips free-tier accounts", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "free", limits: { llm_fix: 0, agent_test: 0 }, used: { llm_fix: 0, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 0 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("skips a subscribed account that has exhausted this period's quota", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "pro", limits: { llm_fix: 15, agent_test: 15 }, used: { llm_fix: 15, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 15 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("skips when the shared llm-fix rate limit bucket is exhausted", async () => {
      checkRateLimitMock.mockReturnValue({ allowed: false });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("never attempts an auto-fix PR for a pull_request event, only a push to the default branch", async () => {
      const request = webhookRequest("pull_request", { action: "opened", repository: REPO, pull_request: { head: { sha: "pr-sha" } }, installation: { id: 42 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(request as any);

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("still returns the normal check-run response even if the auto-fix attempt throws", async () => {
      computeFixPRMock.mockRejectedValue(new Error("boom"));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(pushRequest() as any);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.ok).toBe(true);
    });
  });

  describe("issue_comment (AI-fix Q&A replies)", () => {
    it("no-ops when there are no pending questions on the PR", async () => {
      findPendingQuestionsForPRMock.mockResolvedValue([]);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({}) as any);
      const data = await response.json();

      expect(data.skipped).toContain("no pending AI-fix questions");
      expect(mintInstallationTokenMock).not.toHaveBeenCalled();
    });

    it("no-ops on a comment authored by a bot", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ login: "stopslop-scanner[bot]" }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("bot");
      expect(findPendingQuestionsForPRMock).not.toHaveBeenCalled();
    });

    it("no-ops on a comment that isn't on a PR", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ isPR: false }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("not a PR");
    });

    it("rejects a reply from a commenter who isn't the account that opened the PR", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ login: "some-other-user" }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("commenter isn't the account");
      expect(mintInstallationTokenMock).not.toHaveBeenCalled();
    });

    it("matches a marker-quoted reply, retries the fix, pushes a follow-up commit, and records usage", async () => {
      runScanMock.mockResolvedValue({
        findings: [{ ...finding("dep cve", 8), id: "security.dependency-cves:xyz", checkId: "security.dependency-cves" }],
        skipped: [],
        intake: {},
        passiveSignals: {},
        uncoveredProjects: [],
      });
      generateLlmFixMock.mockResolvedValue({
        fixResult: { checkId: "security.dependency-cves", findingId: "security.dependency-cves:xyz", files: ["package.json"], applied: true, skipped: false },
        changedFile: { path: "package.json", newContent: "{}" },
      });

      const body = `> The workspace package.\n\nIt's Prisma.\n\n<!-- readiness-question:abcDEF123 -->`;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ body }) as any);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.applied).toBe(true);

      // The quoted line and the marker are stripped before reaching the model.
      const retryArgs = generateLlmFixMock.mock.calls[0];
      expect(retryArgs[5]).toBe("It's Prisma.");

      expect(addCommitToFixPRMock).toHaveBeenCalledWith(
        expect.objectContaining({ owner: "acme", repo: "widgets", prNumber: 3, files: [{ path: "package.json", newContent: "{}" }] }),
      );
      expect(recordUsageMock).toHaveBeenCalledWith(7, "llm_fix", expect.any(Number));
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("pushed a fix") }));
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(1);
    });

    it("falls back to the oldest pending question when the reply doesn't quote a marker", async () => {
      const secondPending = { ...PENDING_QUESTION, id: 2, marker: "otherMarker", createdAt: new Date("2026-08-02T00:00:00Z") };
      findPendingQuestionsForPRMock.mockResolvedValue([PENDING_QUESTION, secondPending]);
      runScanMock.mockResolvedValue({
        findings: [{ ...finding("dep cve", 8), id: "security.dependency-cves:xyz", checkId: "security.dependency-cves" }],
        skipped: [],
        intake: {},
        passiveSignals: {},
        uncoveredProjects: [],
      });
      generateLlmFixMock.mockResolvedValue({
        fixResult: { checkId: "security.dependency-cves", findingId: "security.dependency-cves:xyz", files: [], applied: false, skipped: true, reason: "still can't tell" },
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(issueCommentRequest({ body: "It's Prisma, no quote here." }) as any);

      // No marker in the body -> resolves the oldest (PENDING_QUESTION, id 1), not secondPending.
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(1);
    });

    it("posts the model's continued decline as the final word without retrying further", async () => {
      runScanMock.mockResolvedValue({
        findings: [{ ...finding("dep cve", 8), id: "security.dependency-cves:xyz", checkId: "security.dependency-cves" }],
        skipped: [],
        intake: {},
        passiveSignals: {},
        uncoveredProjects: [],
      });
      generateLlmFixMock.mockResolvedValue({
        fixResult: { checkId: "security.dependency-cves", findingId: "security.dependency-cves:xyz", files: [], applied: false, skipped: true, reason: "still unfixable" },
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({}) as any);
      const data = await response.json();

      expect(data.applied).toBe(false);
      expect(addCommitToFixPRMock).not.toHaveBeenCalled();
      expect(recordUsageMock).not.toHaveBeenCalled();
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("still unfixable") }));
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(1);
    });

    it("posts an explanatory comment and skips the retry when the account's quota is exhausted", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "pro", limits: { llm_fix: 15, agent_test: 15 }, used: { llm_fix: 15, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 15 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({}) as any);
      const data = await response.json();

      expect(data.skipped).toBe("quota exhausted");
      expect(generateLlmFixMock).not.toHaveBeenCalled();
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("used all 15") }));
      expect(resolvePendingQuestionMock).not.toHaveBeenCalled();
    });
  });
});
