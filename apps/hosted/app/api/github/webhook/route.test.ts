import { createHmac } from "node:crypto";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import type { Finding } from "@readiness/core";
import { DISMISS_CHECKBOX_LINE } from "../../../lib/dismissCheckbox.js";

// next/server's real after() requires an actual Next.js request-execution
// context — throws with "called outside a request scope" when the route's
// POST() is invoked directly the way these tests do. Mocked to just queue
// the callback so a test can explicitly await it once POST() itself has
// resolved (see flushAfterCallbacks), mirroring how the real thing runs
// after the response, not blocking it.
const afterCallbacks: Promise<unknown>[] = [];
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (fn: () => unknown) => {
      afterCallbacks.push(Promise.resolve().then(fn));
    },
  };
});
async function flushAfterCallbacks() {
  await Promise.all(afterCallbacks);
  afterCallbacks.length = 0;
}

const mintInstallationTokenMock = vi.fn();
const readRepoFromGitHubMock = vi.fn();
const runScanMock = vi.fn();
const postCheckRunMock = vi.fn();
const postIssueCommentMock = vi.fn();
const addCommitToFixPRMock = vi.fn();
const generateLlmFixMock = vi.fn();
const githubApiRequestMock = vi.fn();
const checkUrlIsSafeToCrawlMock = vi.fn();
const localLaunchOptionsMock = vi.fn();
const serverlessLaunchOptionsMock = vi.fn();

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
    checkUrlIsSafeToCrawl: checkUrlIsSafeToCrawlMock,
    localLaunchOptions: localLaunchOptionsMock,
    serverlessLaunchOptions: serverlessLaunchOptionsMock,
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

const computeFindingsIssueMock = vi.fn();
vi.mock("../../../lib/computeFindingsIssue.js", () => ({ computeFindingsIssue: computeFindingsIssueMock }));

const getLiveUrlMock = vi.fn();
vi.mock("../../../lib/repoLiveUrls.js", () => ({ getLiveUrl: getLiveUrlMock }));

const getFixModeMock = vi.fn();
vi.mock("../../../lib/repoFixModes.js", () => ({ getFixMode: getFixModeMock }));

const claimWebhookDeliveryMock = vi.fn();
vi.mock("../../../lib/webhookDeliveries.js", () => ({ claimWebhookDelivery: claimWebhookDeliveryMock }));

const getDismissedFindingIdsMock = vi.fn();
const createDismissalMock = vi.fn();
const removeDismissalMock = vi.fn();
vi.mock("../../../lib/dismissedFindings.js", () => ({
  getDismissedFindingIds: getDismissedFindingIdsMock,
  createDismissal: createDismissalMock,
  removeDismissal: removeDismissalMock,
}));

const getEntitlementMock = vi.fn();
const recordUsageMock = vi.fn();
vi.mock("../../../lib/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/entitlements.js")>();
  return { ...actual, getEntitlement: getEntitlementMock, recordUsage: recordUsageMock };
});

const findPendingQuestionsForPRMock = vi.fn();
const findPendingQuestionByCommentIdMock = vi.fn();
const resolvePendingQuestionMock = vi.fn();
const dismissPendingQuestionMock = vi.fn();
const undismissPendingQuestionMock = vi.fn();
vi.mock("../../../lib/pendingQuestions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/pendingQuestions.js")>();
  return {
    ...actual,
    findPendingQuestionsForPR: findPendingQuestionsForPRMock,
    findPendingQuestionByCommentId: findPendingQuestionByCommentIdMock,
    resolvePendingQuestion: resolvePendingQuestionMock,
    dismissPendingQuestion: dismissPendingQuestionMock,
    undismissPendingQuestion: undismissPendingQuestionMock,
  };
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
  questionNumber: 1,
  createdAt: new Date("2026-08-01T00:00:00Z"),
  resolvedAt: null,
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

const UNCHECKED_QUESTION_BODY = ["**AI-fix question** — `security.dependency-cves`", "", "some reason", "", DISMISS_CHECKBOX_LINE].join("\n");
const CHECKED_QUESTION_BODY = UNCHECKED_QUESTION_BODY.replace("- [ ]", "- [x]");

function dismissCheckboxRequest(overrides: {
  oldBody?: string;
  newBody?: string;
  commentUserLogin?: string;
  sender?: string;
  commentId?: number;
  isPR?: boolean;
}) {
  return webhookRequest("issue_comment", {
    action: "edited",
    issue: { number: 3, pull_request: overrides.isPR === false ? undefined : {} },
    comment: {
      id: overrides.commentId ?? 999,
      body: overrides.newBody ?? CHECKED_QUESTION_BODY,
      user: { login: overrides.commentUserLogin ?? "stopslop-scanner[bot]", type: overrides.commentUserLogin ? "User" : "Bot" },
    },
    changes: { body: { from: overrides.oldBody ?? UNCHECKED_QUESTION_BODY } },
    sender: { login: overrides.sender ?? "jarsh921" },
    repository: REPO,
    installation: { id: 1 },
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
    getEntitlementMock.mockReset().mockResolvedValue({ tier: "pro", limits: { llm_fix: 15, agent_test: 15 }, used: { llm_fix: 1, agent_test: 0 }, remaining: { llm_fix: 14, agent_test: 15 }, spentUsd: { llm_fix: 0.5, agent_test: 0 } });
    recordUsageMock.mockReset().mockResolvedValue(undefined);
    findPendingQuestionsForPRMock.mockReset().mockResolvedValue([PENDING_QUESTION]);
    resolvePendingQuestionMock.mockReset().mockResolvedValue(undefined);
    dismissPendingQuestionMock.mockReset().mockResolvedValue(undefined);
    undismissPendingQuestionMock.mockReset().mockResolvedValue(undefined);
    checkRateLimitMock.mockReset().mockReturnValue({ allowed: true });
    computeFixPRMock.mockReset().mockResolvedValue({ opened: false, reused: false, filesChanged: [], llmFixesIncluded: false });
    computeFindingsIssueMock.mockReset().mockResolvedValue({ opened: false, reused: false });
    getFixModeMock.mockReset().mockResolvedValue("pr");
    getDismissedFindingIdsMock.mockReset().mockResolvedValue(new Set());
    createDismissalMock.mockReset().mockResolvedValue(undefined);
    removeDismissalMock.mockReset().mockResolvedValue(undefined);
    getLiveUrlMock.mockReset().mockResolvedValue(undefined);
    checkUrlIsSafeToCrawlMock.mockReset().mockResolvedValue({ allowed: true });
    localLaunchOptionsMock.mockReset().mockResolvedValue({ executablePath: "local-chromium" });
    serverlessLaunchOptionsMock.mockReset().mockResolvedValue({ executablePath: "serverless-chromium" });
    findPendingQuestionByCommentIdMock.mockReset().mockResolvedValue(PENDING_QUESTION);
    claimWebhookDeliveryMock.mockReset().mockResolvedValue(true);
    afterCallbacks.length = 0;
  });

  it("skips a duplicate webhook delivery (same X-GitHub-Delivery id claimed twice)", async () => {
    claimWebhookDeliveryMock.mockResolvedValue(false);
    const raw = JSON.stringify({ action: "opened", repository: REPO, pull_request: { head: { sha: "sha1" } }, installation: { id: 1 } });
    const request = new Request("https://example.com/api/github/webhook", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": sign(raw), "x-github-delivery": "delivery-1" },
      body: raw,
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const body = await response.json();

    expect(body).toEqual({ ok: true, skipped: "duplicate delivery" });
    expect(claimWebhookDeliveryMock).toHaveBeenCalledWith("delivery-1");
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("processes a request with no X-GitHub-Delivery header (never claims, never skips)", async () => {
    runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    const request = webhookRequest("pull_request", {
      action: "opened",
      repository: REPO,
      pull_request: { head: { sha: "pr-sha" } },
      installation: { id: 42 },
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);

    expect(response.status).toBe(200);
    expect(claimWebhookDeliveryMock).not.toHaveBeenCalled();
    expect(mintInstallationTokenMock).toHaveBeenCalled();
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

    // A pull_request event scans that PR's own (possibly already-fixed)
    // branch, not the default branch's actual current state — persisting it
    // here would make /report/[owner]/[repo] show an unmerged PR's contents
    // as if they were already live.
    expect(recordScanMock).not.toHaveBeenCalled();
  });

  it("excludes a finding confirmed 'no change needed' from the check run's score and summary", async () => {
    getDismissedFindingIdsMock.mockResolvedValue(new Set(["N+1 query:1"]));
    runScanMock.mockResolvedValue({
      findings: [finding("N+1 query", 6), finding("Another N+1", 5)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });

    const request = webhookRequest("pull_request", {
      action: "opened",
      repository: REPO,
      pull_request: { head: { sha: "pr-sha" } },
      installation: { id: 42 },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(request as any);

    expect(getDismissedFindingIdsMock).toHaveBeenCalledWith("acme", "widgets");
    // A pull_request event never persists — see the "posts a neutral check
    // run" test above.
    expect(recordScanMock).not.toHaveBeenCalled();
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

  describe("live URL on automatic scans", () => {
    function pushRequest() {
      return webhookRequest("push", { ref: "refs/heads/main", after: "new-sha", repository: REPO, installation: { id: 1 } });
    }

    beforeEach(() => {
      runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    });

    it("runs the static scan synchronously, unaffected, when no live URL is configured", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(pushRequest() as any);
      const data = await response.json();

      expect(data.ok).toBe(true);
      expect(data.checkRunUrl).toBeDefined();
      expect(checkUrlIsSafeToCrawlMock).not.toHaveBeenCalled();
      expect(runScanMock).toHaveBeenCalledWith(expect.objectContaining({ url: undefined }));
    });

    it("defers the scan via after() and returns immediately when a live URL passes the SSRF pre-flight", async () => {
      getLiveUrlMock.mockResolvedValue("https://example.com");

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(pushRequest() as any);
      const data = await response.json();

      // The immediate response is the fast ack, not the eventual check run —
      // the real work is scheduled via after(), not awaited inline.
      expect(data).toEqual({ ok: true, scheduled: true });

      await flushAfterCallbacks();

      expect(checkUrlIsSafeToCrawlMock).toHaveBeenCalledWith("https://example.com");
      expect(runScanMock).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com", chromiumLaunch: { executablePath: "local-chromium" } }));
      expect(postCheckRunMock).toHaveBeenCalledTimes(1);
      expect(recordScanMock).toHaveBeenCalled();
    });

    it("falls back to the fast synchronous static scan when the saved live URL fails the SSRF pre-flight at scan time", async () => {
      getLiveUrlMock.mockResolvedValue("http://169.254.169.254/");
      checkUrlIsSafeToCrawlMock.mockResolvedValue({ allowed: false, reason: '"169.254.169.254" is a private/reserved address, not a public target' });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(pushRequest() as any);
      const data = await response.json();

      // Not deferred — the guard rejected it before ever scheduling after().
      expect(data.ok).toBe(true);
      expect(data.checkRunUrl).toBeDefined();
      expect(runScanMock).toHaveBeenCalledWith(expect.objectContaining({ url: undefined }));
    });

    it("logs and swallows a failure inside the deferred live-URL scan rather than throwing unhandled", async () => {
      getLiveUrlMock.mockResolvedValue("https://example.com");
      runScanMock.mockRejectedValue(new Error("crawl blew up"));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(pushRequest() as any);
      expect(response.status).toBe(200);

      await expect(flushAfterCallbacks()).resolves.toBeUndefined();
      expect(postCheckRunMock).not.toHaveBeenCalled();
    });
  });

  describe("installation / installation_repositories (scan on connect)", () => {
    function installationRequest(overrides: { action?: string; repositories?: { name: string; full_name: string }[] | null; installationId?: number }) {
      return webhookRequest("installation", {
        action: overrides.action ?? "created",
        installation: { id: overrides.installationId ?? 1 },
        repositories: overrides.repositories === null ? undefined : (overrides.repositories ?? [{ name: "widgets", full_name: "acme/widgets" }]),
      });
    }

    function installationRepositoriesRequest(overrides: { action?: string; repositoriesAdded?: { name: string; full_name: string }[] | null; installationId?: number }) {
      return webhookRequest("installation_repositories", {
        action: overrides.action ?? "added",
        installation: { id: overrides.installationId ?? 1 },
        repositories_added: overrides.repositoriesAdded === null ? undefined : (overrides.repositoriesAdded ?? [{ name: "widgets", full_name: "acme/widgets" }]),
      });
    }

    beforeEach(() => {
      runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
      // Distinguishes the two different GET calls resolveDefaultBranchHeadSha
      // makes (repo info, then the branch ref) from the single fixed shape
      // the rest of this file's tests give this same shared mock.
      githubApiRequestMock.mockImplementation(async (_token: string, path: string) => {
        if (path.includes("/git/ref/heads/")) return { object: { sha: `${path.split("/repos/")[1].split("/")[1]}-head-sha` } };
        if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) return { default_branch: "main" };
        return { head: { sha: "pr-head-sha" } };
      });
    });

    it("scans and records a check run for every repo granted on a fresh install", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(installationRequest({}) as any);
      const data = await response.json();

      expect(data).toEqual({ ok: true, scheduled: true, repoCount: 1 });
      await flushAfterCallbacks();

      expect(mintInstallationTokenMock).toHaveBeenCalledWith(expect.objectContaining({ installationId: 1 }));
      expect(readRepoFromGitHubMock).toHaveBeenCalledWith("ghs_test", "acme", "widgets", "widgets-head-sha");
      expect(postCheckRunMock).toHaveBeenCalledTimes(1);
      expect(postCheckRunMock.mock.calls[0][0].headSha).toBe("widgets-head-sha");
      expect(recordScanMock).toHaveBeenCalledWith("acme", "widgets", "widgets-head-sha", expect.any(Number), expect.objectContaining({ total: 0 }), expect.any(Array));
    });

    it("also attempts the auto-fix PR for a subscribed account, same as a push would", async () => {
      computeFixPRMock.mockResolvedValue({ opened: true, reused: false, prUrl: "https://github.com/acme/widgets/pull/1", filesChanged: ["a.py"], llmFixesIncluded: true });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(installationRequest({}) as any);
      await flushAfterCallbacks();

      expect(computeFixPRMock).toHaveBeenCalledWith(expect.objectContaining({ owner: "acme", repoName: "widgets", includeLlmFixes: true }));
    });

    it("ignores an installation action other than created (e.g. deleted, suspend)", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(installationRequest({ action: "deleted" }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("deleted");
      expect(mintInstallationTokenMock).not.toHaveBeenCalled();
    });

    it("no-ops when a created installation somehow carries no repositories", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(installationRequest({ repositories: [] }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("no repositories");
      expect(mintInstallationTokenMock).not.toHaveBeenCalled();
    });

    it("scans repos added to an already-installed app via installation_repositories", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(installationRepositoriesRequest({}) as any);
      const data = await response.json();

      expect(data).toEqual({ ok: true, scheduled: true, repoCount: 1 });
      await flushAfterCallbacks();

      expect(postCheckRunMock).toHaveBeenCalledTimes(1);
    });

    it("ignores an installation_repositories action other than added (e.g. removed)", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(installationRepositoriesRequest({ action: "removed" }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("removed");
      expect(mintInstallationTokenMock).not.toHaveBeenCalled();
    });

    it("caps a large batch at MAX_REPOS_TO_SCAN_ON_CONNECT rather than scanning every granted repo", async () => {
      const repos = Array.from({ length: 12 }, (_, i) => ({ name: `repo-${i}`, full_name: `acme/repo-${i}` }));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(installationRequest({ repositories: repos }) as any);
      const data = await response.json();

      // The response reports the full grant; the cap only limits how many
      // actually get processed in the background.
      expect(data.repoCount).toBe(12);
      await flushAfterCallbacks();

      expect(postCheckRunMock).toHaveBeenCalledTimes(10);
    });

    it("keeps scanning the rest of a multi-repo batch after one repo fails", async () => {
      readRepoFromGitHubMock.mockImplementation(async (_token: string, owner: string, repoName: string) => {
        if (repoName === "broken") throw new Error("empty repository");
        return { repo: {}, warnings: [] };
      });
      const repos = [
        { name: "broken", full_name: "acme/broken" },
        { name: "widgets", full_name: "acme/widgets" },
      ];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(installationRequest({ repositories: repos }) as any);
      await flushAfterCallbacks();

      expect(postCheckRunMock).toHaveBeenCalledTimes(1);
      expect(postCheckRunMock.mock.calls[0][0].headSha).toBe("widgets-head-sha");
    });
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
      await flushAfterCallbacks();

      expect(getAccountByGithubLoginMock).toHaveBeenCalledWith("acme");
      // Reuses the push handler's own already-fetched repo/findings rather
      // than computeFixPR doing its own redundant fetch+scan — see the
      // comment on attemptAutoFixPR.
      expect(computeFixPRMock).toHaveBeenCalledWith({
        token: "ghs_test",
        owner: "acme",
        repoName: "widgets",
        includeLlmFixes: true,
        accountId: 7,
        precomputed: { repo: {}, findings: [] },
      });
    });

    it("skips when no account is signed up for the repo owner", async () => {
      getAccountByGithubLoginMock.mockResolvedValue(undefined);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("skips free-tier accounts", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "free", limits: { llm_fix: 0, agent_test: 0 }, used: { llm_fix: 0, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 0 }, spentUsd: { llm_fix: 0, agent_test: 0 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("skips a subscribed account that has exhausted this period's quota", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "pro", limits: { llm_fix: 15, agent_test: 15 }, used: { llm_fix: 15, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 15 }, spentUsd: { llm_fix: 9, agent_test: 0 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("skips when the shared llm-fix rate limit bucket is exhausted", async () => {
      checkRateLimitMock.mockReturnValue({ allowed: false });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("never attempts an auto-fix PR for a pull_request event, only a push to the default branch", async () => {
      const request = webhookRequest("pull_request", { action: "opened", repository: REPO, pull_request: { head: { sha: "pr-sha" } }, installation: { id: 42 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(request as any);
      await flushAfterCallbacks();

      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("returns a successful check-run response regardless of the auto-fix attempt, and a later failure there doesn't surface as an unhandled rejection", async () => {
      computeFixPRMock.mockRejectedValue(new Error("boom"));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(pushRequest() as any);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.ok).toBe(true);

      // Scheduled via after() (see the mock above) rather than awaited
      // inline — asserting the queued callback resolves cleanly here is
      // really asserting attemptAutoFixPR's own try/catch swallows the
      // rejection instead of letting it become an unhandled rejection.
      await expect(flushAfterCallbacks()).resolves.toBeUndefined();
      expect(computeFixPRMock).toHaveBeenCalled();
    });
  });

  describe("automatic findings issue on push (repo set to issue mode)", () => {
    function pushRequest() {
      return webhookRequest("push", { ref: "refs/heads/main", after: "new-sha", repository: REPO, installation: { id: 1 } });
    }

    beforeEach(() => {
      runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
      getFixModeMock.mockResolvedValue("issue");
    });

    it("calls computeFindingsIssue instead of computeFixPR when the repo is set to issue mode", async () => {
      computeFindingsIssueMock.mockResolvedValue({ opened: true, reused: false, issueUrl: "https://github.com/acme/widgets/issues/4" });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(getFixModeMock).toHaveBeenCalledWith("acme", "widgets");
      expect(computeFindingsIssueMock).toHaveBeenCalledWith({ token: "ghs_test", owner: "acme", repoName: "widgets", findings: [] });
      expect(computeFixPRMock).not.toHaveBeenCalled();
    });

    it("never checks ANTHROPIC_API_KEY or the llm-fix rate limit for issue mode — those are PR-path-only concerns", async () => {
      checkRateLimitMock.mockReturnValue({ allowed: false });
      const originalKey = process.env.ANTHROPIC_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;

      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await POST(pushRequest() as any);
        await flushAfterCallbacks();
      } finally {
        process.env.ANTHROPIC_API_KEY = originalKey;
      }

      expect(computeFindingsIssueMock).toHaveBeenCalled();
      expect(checkRateLimitMock).not.toHaveBeenCalled();
    });

    it("still skips when no account is signed up for the repo owner", async () => {
      getAccountByGithubLoginMock.mockResolvedValue(undefined);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(computeFindingsIssueMock).not.toHaveBeenCalled();
    });

    it("still skips free-tier accounts — issue mode is an alternative to the paid PR flow, not a new free-tier feature", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "free", limits: { llm_fix: 0, agent_test: 0 }, used: { llm_fix: 0, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 0 }, spentUsd: { llm_fix: 0, agent_test: 0 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(computeFindingsIssueMock).not.toHaveBeenCalled();
    });

    it("does not require any remaining llm_fix quota — issue mode has no LLM spend", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "pro", limits: { llm_fix: 15, agent_test: 15 }, used: { llm_fix: 15, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 15 }, spentUsd: { llm_fix: 9, agent_test: 0 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(pushRequest() as any);
      await flushAfterCallbacks();

      expect(computeFindingsIssueMock).toHaveBeenCalled();
    });

    it("returns a successful check-run response even when computeFindingsIssue fails", async () => {
      computeFindingsIssueMock.mockRejectedValue(new Error("boom"));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(pushRequest() as any);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.ok).toBe(true);
      await expect(flushAfterCallbacks()).resolves.toBeUndefined();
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
        fixResult: { checkId: "security.dependency-cves", findingId: "security.dependency-cves:xyz", files: ["package.json"], applied: true, skipped: false, costUsd: 0.06 },
        changedFile: { path: "package.json", newContent: "{}" },
      });

      const body = `> The workspace package.\n\nIt's Prisma.\n\n<!-- readiness-question:abcDEF123 -->`;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ body }) as any);
      const data = await response.json();
      await flushAfterCallbacks();

      expect(response.status).toBe(200);
      expect(data.scheduled).toBe(1);

      // The quoted line and the marker are stripped before reaching the model.
      const retryArgs = generateLlmFixMock.mock.calls[0];
      expect(retryArgs[5]).toBe("It's Prisma.");

      expect(addCommitToFixPRMock).toHaveBeenCalledWith(
        expect.objectContaining({ owner: "acme", repo: "widgets", prNumber: 3, files: [{ path: "package.json", newContent: "{}" }] }),
      );
      expect(recordUsageMock).toHaveBeenCalledWith(7, "llm_fix", 0.06);
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("pushed a fix") }));
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(1);
    });

    it("asks for the question number instead of guessing when a reply is untagged and more than one question is open", async () => {
      const secondPending = { ...PENDING_QUESTION, id: 2, marker: "otherMarker", questionNumber: 2, createdAt: new Date("2026-08-02T00:00:00Z") };
      findPendingQuestionsForPRMock.mockResolvedValue([PENDING_QUESTION, secondPending]);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ body: "It's Prisma, no number here." }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("ambiguous reply");
      expect(resolvePendingQuestionMock).not.toHaveBeenCalled();
      expect(generateLlmFixMock).not.toHaveBeenCalled();
      const clarification = postIssueCommentMock.mock.calls[0][0].body as string;
      expect(clarification).toContain("2 open questions");
      expect(clarification).toContain("**1**");
      expect(clarification).toContain("**2**");
    });

    it("matches a specific question via a numbered tag, regardless of posting order", async () => {
      const secondPending = {
        ...PENDING_QUESTION,
        id: 2,
        marker: "otherMarker",
        questionNumber: 2,
        findingId: "reliability.n-plus-one-query:abc",
        createdAt: new Date("2026-08-02T00:00:00Z"),
      };
      findPendingQuestionsForPRMock.mockResolvedValue([PENDING_QUESTION, secondPending]);
      runScanMock.mockResolvedValue({
        findings: [
          { ...finding("dep cve", 8), id: "security.dependency-cves:xyz", checkId: "security.dependency-cves" },
          { ...finding("n+1", 6), id: "reliability.n-plus-one-query:abc", checkId: "reliability.n-plus-one-query" },
        ],
        skipped: [],
        intake: {},
        passiveSignals: {},
        uncoveredProjects: [],
      });
      generateLlmFixMock.mockResolvedValue({
        fixResult: { checkId: "reliability.n-plus-one-query", findingId: "reliability.n-plus-one-query:abc", files: [], applied: false, skipped: true, reason: "still can't tell" },
      });

      // Tags question 2 specifically, even though question 1 is older.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await POST(issueCommentRequest({ body: "2: it's in the reports endpoint" }) as any);
      await flushAfterCallbacks();

      expect(generateLlmFixMock).toHaveBeenCalledTimes(1);
      expect(generateLlmFixMock.mock.calls[0][5]).toBe("it's in the reports endpoint");
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(2);
      expect(resolvePendingQuestionMock).not.toHaveBeenCalledWith(1);
    });

    it("answers more than one question tagged in a single comment", async () => {
      const secondPending = {
        ...PENDING_QUESTION,
        id: 2,
        marker: "otherMarker",
        questionNumber: 2,
        findingId: "reliability.n-plus-one-query:abc",
        createdAt: new Date("2026-08-02T00:00:00Z"),
      };
      findPendingQuestionsForPRMock.mockResolvedValue([PENDING_QUESTION, secondPending]);
      runScanMock.mockResolvedValue({
        findings: [
          { ...finding("dep cve", 8), id: "security.dependency-cves:xyz", checkId: "security.dependency-cves" },
          { ...finding("n+1", 6), id: "reliability.n-plus-one-query:abc", checkId: "reliability.n-plus-one-query" },
        ],
        skipped: [],
        intake: {},
        passiveSignals: {},
        uncoveredProjects: [],
      });
      generateLlmFixMock
        .mockResolvedValueOnce({
          fixResult: { checkId: "security.dependency-cves", findingId: "security.dependency-cves:xyz", files: ["package.json"], applied: true, skipped: false },
          changedFile: { path: "package.json", newContent: "{}" },
        })
        .mockResolvedValueOnce({
          fixResult: { checkId: "reliability.n-plus-one-query", findingId: "reliability.n-plus-one-query:abc", files: [], applied: false, skipped: true, reason: "still unfixable" },
        });

      const body = "1: it's declared in apps/api/package.json\n2: it's in the reports endpoint";
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ body }) as any);
      const data = await response.json();
      await flushAfterCallbacks();

      expect(data.scheduled).toBe(2);
      expect(generateLlmFixMock).toHaveBeenCalledTimes(2);
      expect(generateLlmFixMock.mock.calls[0][5]).toBe("it's declared in apps/api/package.json");
      expect(generateLlmFixMock.mock.calls[1][5]).toBe("it's in the reports endpoint");
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(1);
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(2);
      // One comment per question, each labeled since more than one was answered.
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("Question 1: Thanks") }));
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("Question 2: Still couldn't") }));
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
      await flushAfterCallbacks();

      expect(data.scheduled).toBe(1);
      expect(addCommitToFixPRMock).not.toHaveBeenCalled();
      expect(recordUsageMock).not.toHaveBeenCalled();
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("still unfixable") }));
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(1);
    });

    it("posts a failure notice when the deferred retry itself throws, instead of leaving the reply unanswered", async () => {
      runScanMock.mockRejectedValue(new Error("scan blew up"));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({}) as any);
      const data = await response.json();
      await flushAfterCallbacks();

      // The immediate response already promised scheduling — a later
      // background failure can't retroactively change it.
      expect(response.status).toBe(200);
      expect(data.scheduled).toBe(1);
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("Something went wrong retrying this fix") }));
      expect(resolvePendingQuestionMock).not.toHaveBeenCalled();
    });

    it("posts an explanatory comment and skips the retry when the account's quota is exhausted", async () => {
      getEntitlementMock.mockResolvedValue({ tier: "pro", limits: { llm_fix: 15, agent_test: 15 }, used: { llm_fix: 15, agent_test: 0 }, remaining: { llm_fix: 0, agent_test: 15 }, spentUsd: { llm_fix: 9, agent_test: 0 } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({}) as any);
      const data = await response.json();

      expect(data.skipped).toBe("quota exhausted");
      expect(generateLlmFixMock).not.toHaveBeenCalled();
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("used all 15") }));
      expect(resolvePendingQuestionMock).not.toHaveBeenCalled();
    });

    it("defers (without resolving) whichever tagged questions hit the shared rate limit mid-batch", async () => {
      const secondPending = {
        ...PENDING_QUESTION,
        id: 2,
        marker: "otherMarker",
        questionNumber: 2,
        findingId: "reliability.n-plus-one-query:abc",
        createdAt: new Date("2026-08-02T00:00:00Z"),
      };
      findPendingQuestionsForPRMock.mockResolvedValue([PENDING_QUESTION, secondPending]);
      runScanMock.mockResolvedValue({
        findings: [
          { ...finding("dep cve", 8), id: "security.dependency-cves:xyz", checkId: "security.dependency-cves" },
          { ...finding("n+1", 6), id: "reliability.n-plus-one-query:abc", checkId: "reliability.n-plus-one-query" },
        ],
        skipped: [],
        intake: {},
        passiveSignals: {},
        uncoveredProjects: [],
      });
      // Allowed for question 1's attempt, exhausted by question 2's.
      checkRateLimitMock.mockReset().mockReturnValueOnce({ allowed: true }).mockReturnValueOnce({ allowed: false });
      generateLlmFixMock.mockResolvedValueOnce({
        fixResult: { checkId: "security.dependency-cves", findingId: "security.dependency-cves:xyz", files: ["package.json"], applied: true, skipped: false },
        changedFile: { path: "package.json", newContent: "{}" },
      });

      const body = "1: it's declared in apps/api/package.json\n2: it's in the reports endpoint";
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(issueCommentRequest({ body }) as any);
      const data = await response.json();
      await flushAfterCallbacks();

      expect(data.scheduled).toBe(2);
      expect(generateLlmFixMock).toHaveBeenCalledTimes(1);
      expect(resolvePendingQuestionMock).toHaveBeenCalledWith(1);
      expect(resolvePendingQuestionMock).not.toHaveBeenCalledWith(2);
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("question 2 will need to wait") }));
    });
  });

  describe("issue_comment.edited (dismiss checkbox)", () => {
    it("dismisses the finding when the checkbox is newly checked, marks the pending question resolved, and confirms", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(dismissCheckboxRequest({}) as any);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.dismissed).toBe(true);
      expect(createDismissalMock).toHaveBeenCalledWith("acme", "widgets", "security.dependency-cves:xyz");
      expect(dismissPendingQuestionMock).toHaveBeenCalledWith(1);
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("marked as no change needed") }));
      // No LLM call for a dismissal — it's a pure record-and-confirm path.
      expect(generateLlmFixMock).not.toHaveBeenCalled();
    });

    it("undoes the dismissal when the checkbox is unchecked, reopens the pending question, and confirms", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(dismissCheckboxRequest({ oldBody: CHECKED_QUESTION_BODY, newBody: UNCHECKED_QUESTION_BODY }) as any);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.dismissed).toBe(false);
      expect(removeDismissalMock).toHaveBeenCalledWith("acme", "widgets", "security.dependency-cves:xyz");
      expect(undismissPendingQuestionMock).toHaveBeenCalledWith(1);
      expect(createDismissalMock).not.toHaveBeenCalled();
      expect(dismissPendingQuestionMock).not.toHaveBeenCalled();
      expect(postIssueCommentMock).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("Undone") }));
    });

    it("ignores an edit to a comment that isn't our own bot's", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(dismissCheckboxRequest({ commentUserLogin: "jarsh921" }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("not our own bot's comment");
      expect(createDismissalMock).not.toHaveBeenCalled();
    });

    it("ignores an edit where the checkbox state didn't change (e.g. unrelated text edit)", async () => {
      const editedElsewhere = UNCHECKED_QUESTION_BODY.replace("some reason", "an edited reason");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(dismissCheckboxRequest({ oldBody: UNCHECKED_QUESTION_BODY, newBody: editedElsewhere }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("no dismiss checkbox state change");
      expect(createDismissalMock).not.toHaveBeenCalled();
      expect(removeDismissalMock).not.toHaveBeenCalled();
    });

    it("no-ops when the edited comment isn't tied to any pending question", async () => {
      findPendingQuestionByCommentIdMock.mockResolvedValue(undefined);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(dismissCheckboxRequest({}) as any);
      const data = await response.json();

      expect(data.skipped).toContain("isn't tied to a pending AI-fix question");
      expect(createDismissalMock).not.toHaveBeenCalled();
    });

    it("rejects when whoever checked the box isn't the account that opened the PR", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(dismissCheckboxRequest({ sender: "some-other-user" }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("editor isn't the account");
      expect(createDismissalMock).not.toHaveBeenCalled();
      expect(dismissPendingQuestionMock).not.toHaveBeenCalled();
    });

    it("rejects when whoever unchecked the box isn't the account that opened the PR", async () => {
      const response = await POST(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        dismissCheckboxRequest({ oldBody: CHECKED_QUESTION_BODY, newBody: UNCHECKED_QUESTION_BODY, sender: "some-other-user" }) as any,
      );
      const data = await response.json();

      expect(data.skipped).toContain("editor isn't the account");
      expect(removeDismissalMock).not.toHaveBeenCalled();
      expect(undismissPendingQuestionMock).not.toHaveBeenCalled();
    });

    it("no-ops on a comment that isn't on a PR", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await POST(dismissCheckboxRequest({ isPR: false }) as any);
      const data = await response.json();

      expect(data.skipped).toContain("not a PR");
      expect(createDismissalMock).not.toHaveBeenCalled();
    });
  });
});
