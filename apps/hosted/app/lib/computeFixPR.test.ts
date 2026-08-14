import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Finding, RepoHandle } from "@readiness/core";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";

const findOpenFixPullRequestMock = vi.fn();
const readRepoFromGitHubMock = vi.fn();
const runScanMock = vi.fn();
const computeFixesForPRMock = vi.fn();
const computeLlmFixesForPRMock = vi.fn();
const createFixPullRequestMock = vi.fn();
const regenerateLockfileMock = vi.fn();
const writeTestSuiteFixMock = vi.fn();
const writeCoverageTestFixesMock = vi.fn();
const githubApiRequestMock = vi.fn();
const postIssueCommentMock = vi.fn();

vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    findOpenFixPullRequest: findOpenFixPullRequestMock,
    readRepoFromGitHub: readRepoFromGitHubMock,
    runScan: runScanMock,
    computeFixesForPR: computeFixesForPRMock,
    computeLlmFixesForPR: computeLlmFixesForPRMock,
    createFixPullRequest: createFixPullRequestMock,
    regenerateLockfile: regenerateLockfileMock,
    writeTestSuiteFix: writeTestSuiteFixMock,
    writeCoverageTestFixes: writeCoverageTestFixesMock,
    githubApiRequest: githubApiRequestMock,
    postIssueComment: postIssueCommentMock,
  };
});

const recordUsageMock = vi.fn();
const getEntitlementMock = vi.fn();
vi.mock("./entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./entitlements.js")>();
  return { ...actual, recordUsage: recordUsageMock, getEntitlement: getEntitlementMock };
});

const postLlmFixQuestionsMock = vi.fn();
vi.mock("./postLlmFixQuestions.js", () => ({ postLlmFixQuestions: postLlmFixQuestionsMock }));

const getDismissedFindingIdsMock = vi.fn();
vi.mock("./dismissedFindings.js", () => ({ getDismissedFindingIds: getDismissedFindingIdsMock }));

const { computeFixPR } = await import("./computeFixPR.js");

function finding(checkId: string, id: string, fixAvailable: boolean): Finding {
  return {
    id,
    checkId,
    domain: "reliability",
    title: id,
    detail: "x",
    severity: 6,
    confidence: 1,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "x", fixAvailable },
  };
}

describe("computeFixPR", () => {
  beforeEach(() => {
    findOpenFixPullRequestMock.mockReset().mockResolvedValue(undefined);
    readRepoFromGitHubMock.mockReset().mockResolvedValue({ repo: {} });
    runScanMock.mockReset().mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    computeFixesForPRMock.mockReset().mockResolvedValue({ fixResults: [], changedFiles: [] });
    computeLlmFixesForPRMock.mockReset().mockResolvedValue({ fixResults: [], changedFiles: [] });
    createFixPullRequestMock.mockReset().mockResolvedValue({ prUrl: "https://github.com/acme/widgets/pull/9", branchName: "readiness-fixes-x", number: 9 });
    regenerateLockfileMock.mockReset();
    writeTestSuiteFixMock.mockReset().mockResolvedValue({ fixResult: { checkId: "functional.missing-test-coverage", files: [], applied: false, skipped: true, reason: "no unit/integration test-coverage finding to act on" }, changedFiles: [] });
    writeCoverageTestFixesMock.mockReset().mockResolvedValue({ fixResults: [], changedFiles: [] });
    recordUsageMock.mockReset().mockResolvedValue(undefined);
    getEntitlementMock.mockReset().mockResolvedValue({
      tier: "pro",
      limits: { llm_fix: 60, agent_test: 15 },
      used: { llm_fix: 0, agent_test: 0 },
      remaining: { llm_fix: 60, agent_test: 15 },
      spentUsd: { llm_fix: 0, agent_test: 0 },
    });
    postLlmFixQuestionsMock.mockReset().mockResolvedValue(undefined);
    getDismissedFindingIdsMock.mockReset().mockResolvedValue(new Set());
    githubApiRequestMock.mockReset();
    postIssueCommentMock.mockReset().mockResolvedValue({ commentId: 1, commentUrl: "https://github.com/acme/widgets/pull/3#issuecomment-1" });
  });

  it("reuses an already-open fix PR, still scanning (to compare) but skipping the fix pipeline", async () => {
    findOpenFixPullRequestMock.mockResolvedValue({ prUrl: "https://github.com/acme/widgets/pull/3", number: 3 });
    runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result).toEqual({ opened: false, reused: true, prUrl: "https://github.com/acme/widgets/pull/3", filesChanged: [], llmFixesIncluded: false });
    expect(readRepoFromGitHubMock).toHaveBeenCalled();
    // No findings at all — buildFullFindingsSection short-circuits, no point comparing/posting.
    expect(githubApiRequestMock).not.toHaveBeenCalled();
    expect(computeFixesForPRMock).not.toHaveBeenCalled();
    expect(computeLlmFixesForPRMock).not.toHaveBeenCalled();
  });

  it("posts an updated-results comment on an existing PR when the scan now differs from what the PR last said", async () => {
    findOpenFixPullRequestMock.mockResolvedValue({ prUrl: "https://github.com/acme/widgets/pull/3", number: 3 });
    runScanMock.mockResolvedValue({
      findings: [finding("reliability.n-plus-one-query", "f1", false), finding("security.missing-rate-limit", "f2", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    githubApiRequestMock.mockImplementation((_token: string, path: string) => {
      if (path.includes("/pulls/3")) return Promise.resolve({ body: "Full scan results — 90% readiness, 1 finding" });
      if (path.includes("/comments")) return Promise.resolve([]);
      throw new Error(`unexpected path ${path}`);
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(postIssueCommentMock).toHaveBeenCalledTimes(1);
    const posted = postIssueCommentMock.mock.calls[0][0];
    expect(posted.prNumber).toBe(3);
    expect(posted.body).toContain("Updated scan results");
    expect(posted.body).toContain("2 findings");
  });

  it("does not repost when the scan matches what the PR already says", async () => {
    findOpenFixPullRequestMock.mockResolvedValue({ prUrl: "https://github.com/acme/widgets/pull/3", number: 3 });
    const f = finding("reliability.n-plus-one-query", "f1", false);
    runScanMock.mockResolvedValue({ findings: [f], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    const actualScore = computeReadinessScore(rankByRiskReductionPerEffort([f], { sort: "risk" }));
    githubApiRequestMock.mockImplementation((_token: string, path: string) => {
      if (path.includes("/pulls/3")) return Promise.resolve({ body: `Full scan results — ${actualScore}% readiness, 1 finding` });
      if (path.includes("/comments")) return Promise.resolve([]);
      throw new Error(`unexpected path ${path}`);
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(postIssueCommentMock).not.toHaveBeenCalled();
  });

  it("prefers the last posted update comment over the PR body as the comparison baseline", async () => {
    findOpenFixPullRequestMock.mockResolvedValue({ prUrl: "https://github.com/acme/widgets/pull/3", number: 3 });
    const f = finding("reliability.n-plus-one-query", "f1", false);
    runScanMock.mockResolvedValue({ findings: [f], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    const actualScore = computeReadinessScore(rankByRiskReductionPerEffort([f], { sort: "risk" }));
    githubApiRequestMock.mockImplementation((_token: string, path: string) => {
      if (path.includes("/pulls/3")) return Promise.resolve({ body: "Full scan results — 50% readiness, 9 findings" });
      if (path.includes("/comments")) {
        return Promise.resolve([
          { body: `🔄 Updated scan results — a scan since this PR opened found a different picture:\n\nFull scan results — ${actualScore}% readiness, 1 finding` },
        ]);
      }
      throw new Error(`unexpected path ${path}`);
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    // Matches the update comment's figures, not the stale PR body — no new comment.
    expect(postIssueCommentMock).not.toHaveBeenCalled();
  });

  it("returns opened:false with no PR when nothing is fixable", async () => {
    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false });

    expect(result.opened).toBe(false);
    expect(result.reused).toBe(false);
    expect(createFixPullRequestMock).not.toHaveBeenCalled();
  });

  it("skips its own fetch/scan/dismissed-lookup entirely when given a precomputed repo+findings", async () => {
    const precomputedRepo = { readFile: vi.fn(), glob: vi.fn() } as unknown as RepoHandle;
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });

    const result = await computeFixPR({
      token: "t",
      owner: "acme",
      repoName: "widgets",
      includeLlmFixes: false,
      precomputed: { repo: precomputedRepo, findings: [finding("security.missing-headers", "security.missing-headers:1", true)] },
    });

    expect(result.opened).toBe(true);
    expect(readRepoFromGitHubMock).not.toHaveBeenCalled();
    expect(runScanMock).not.toHaveBeenCalled();
    expect(getDismissedFindingIdsMock).not.toHaveBeenCalled();
    // The precomputed repo handle itself flows through to the fix computation.
    expect(computeFixesForPRMock).toHaveBeenCalledWith(expect.any(Array), precomputedRepo);
  });

  it("never fixes, asks about, or opens a PR for a finding confirmed 'no change needed'", async () => {
    getDismissedFindingIdsMock.mockResolvedValue(new Set(["security.missing-headers:1"]));
    runScanMock.mockResolvedValue({
      findings: [finding("security.missing-headers", "security.missing-headers:1", true)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false });

    expect(getDismissedFindingIdsMock).toHaveBeenCalledWith("acme", "widgets");
    expect(computeFixesForPRMock).toHaveBeenCalledWith([], expect.anything());
    expect(result.opened).toBe(false);
    expect(createFixPullRequestMock).not.toHaveBeenCalled();
  });

  it("still fixes an undismissed finding when only some findings on the repo are dismissed", async () => {
    getDismissedFindingIdsMock.mockResolvedValue(new Set(["security.missing-headers:1"]));
    runScanMock.mockResolvedValue({
      findings: [finding("security.missing-headers", "security.missing-headers:1", true), finding("security.missing-headers", "security.missing-headers:2", true)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false });

    expect(computeFixesForPRMock).toHaveBeenCalledWith([expect.objectContaining({ id: "security.missing-headers:2" })], expect.anything());
    expect(result.opened).toBe(true);
  });

  it("opens a PR from deterministic fixes alone when includeLlmFixes is false", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("security.missing-headers", "security.missing-headers:1", true)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false });

    expect(result.opened).toBe(true);
    expect(result.filesChanged).toEqual(["next.config.js"]);
    expect(result.llmFixesIncluded).toBe(false);
    expect(computeLlmFixesForPRMock).not.toHaveBeenCalled();
    expect(recordUsageMock).not.toHaveBeenCalled();
    // Singular, deterministic-only — no dangling "and 0 AI fixes".
    expect(createFixPullRequestMock.mock.calls[0][0].title).toBe("SlopStopper: apply 1 auto-fix");
  });

  it("titles an AI-fixes-only PR without an auto-fix count, and pluralizes both counts correctly", async () => {
    readRepoFromGitHubMock.mockResolvedValue({ repo: { readFile: vi.fn(async () => undefined) } });
    runScanMock.mockResolvedValue({
      findings: [
        finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false),
        finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:2", false),
      ],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [] });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [
        { checkId: "reliability.n-plus-one-query", findingId: "reliability.n-plus-one-query:1", files: ["app.py"], applied: true, skipped: false, costUsd: 0.01 },
        { checkId: "reliability.n-plus-one-query", findingId: "reliability.n-plus-one-query:2", files: ["app2.py"], applied: true, skipped: false, costUsd: 0.01 },
      ],
      changedFiles: [
        { path: "app.py", newContent: "y" },
        { path: "app2.py", newContent: "z" },
      ],
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(createFixPullRequestMock.mock.calls[0][0].title).toBe("SlopStopper: apply 2 AI fixes");
  });

  it("bundles deterministic and AI fixes into one PR, bills the account, and posts follow-up questions", async () => {
    runScanMock.mockResolvedValue({
      findings: [
        finding("security.missing-headers", "security.missing-headers:1", true),
        finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false),
      ],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [
        {
          checkId: "reliability.n-plus-one-query",
          findingId: "reliability.n-plus-one-query:1",
          files: ["app.py"],
          applied: true,
          skipped: false,
          costUsd: 0.03,
        },
      ],
      changedFiles: [{ path: "app.py", newContent: "y" }],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(true);
    expect(result.llmFixesIncluded).toBe(true);
    expect(result.filesChanged.sort()).toEqual(["app.py", "next.config.js"]);
    expect(recordUsageMock).toHaveBeenCalledWith(7, "llm_fix", 0.03);
    expect(recordUsageMock).toHaveBeenCalledTimes(1);

    expect(createFixPullRequestMock.mock.calls[0][0].title).toBe("SlopStopper: apply 1 auto-fix and 1 AI fix");

    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("AI-generated fixes");
  });

  it("records usage once PER APPLIED FIX with that fix's own cost, not once per PR with the total — and never for a declined attempt even though it spent real tokens too", async () => {
    readRepoFromGitHubMock.mockResolvedValue({ repo: { readFile: vi.fn(async () => undefined) } });
    runScanMock.mockResolvedValue({
      findings: [
        finding("security.dependency-cves", "security.dependency-cves:npm:next@14.2.5", false),
        finding("security.dependency-cves", "security.dependency-cves:npm:lodash@4.17.15", false),
        finding("security.missing-rate-limit", "security.missing-rate-limit:1", false),
      ],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [] });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [
        { checkId: "security.dependency-cves", findingId: "security.dependency-cves:npm:next@14.2.5", files: ["package.json"], applied: true, skipped: false, costUsd: 0.02 },
        { checkId: "security.dependency-cves", findingId: "security.dependency-cves:npm:lodash@4.17.15", files: ["package.json"], applied: true, skipped: false, costUsd: 0.03 },
        { checkId: "security.missing-rate-limit", findingId: "security.missing-rate-limit:1", files: [], applied: false, skipped: true, reason: "declined", declineNeedsHumanInput: true },
      ],
      changedFiles: [{ path: "package.json", newContent: "x" }],
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(recordUsageMock).toHaveBeenCalledTimes(2);
    expect(recordUsageMock).toHaveBeenNthCalledWith(1, 7, "llm_fix", 0.02);
    expect(recordUsageMock).toHaveBeenNthCalledWith(2, 7, "llm_fix", 0.03);
  });

  it("labels multiple fixed dependency-cves findings with their package@version instead of a repeated bare checkId", async () => {
    readRepoFromGitHubMock.mockResolvedValue({ repo: { readFile: vi.fn(async () => undefined) } });
    runScanMock.mockResolvedValue({
      findings: [
        finding("security.dependency-cves", "security.dependency-cves:npm:next@14.2.5", false),
        finding("security.dependency-cves", "security.dependency-cves:npm:lodash@4.17.15", false),
      ],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [] });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [
        { checkId: "security.dependency-cves", findingId: "security.dependency-cves:npm:next@14.2.5", files: ["package.json"], applied: true, skipped: false },
        { checkId: "security.dependency-cves", findingId: "security.dependency-cves:npm:lodash@4.17.15", files: ["package.json"], applied: true, skipped: false },
      ],
      changedFiles: [{ path: "package.json", newContent: "x" }],
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("- security.dependency-cves (next@14.2.5)");
    expect(prBody).toContain("- security.dependency-cves (lodash@4.17.15)");
    expect(prBody).not.toMatch(/security\.dependency-cves, security\.dependency-cves/);
  });

  it("includes the full scan results (not just what's fixed) and a link to the site report, grouped by domain", async () => {
    runScanMock.mockResolvedValue({
      findings: [
        finding("security.missing-headers", "security.missing-headers:1", true),
        // Never fixed by anything (fixAvailable: false, not in any fix
        // result) — this is exactly the case the feature is for: it must
        // still show up in the PR body's full-results section.
        { ...finding("security.missing-rls", "security.missing-rls:1", false), domain: "security" as const, title: "No row-level security policy" },
        finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false),
      ],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false });

    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("Full scan results");
    expect(prBody).toContain("**Security**");
    expect(prBody).toContain("**Reliability**");
    expect(prBody).toContain("No row-level security policy"); // the never-fixed finding
    expect(prBody).toContain("https://theslopstopper.com/report/acme/widgets");

    // No raw severity/confidence numbers in this view — concise by request.
    expect(prBody).not.toMatch(/\(sev \d+, conf \d/);

    const lines = prBody.split("\n");
    // finding()'s title defaults to its id — "security.missing-headers:1" is
    // the deterministically-fixed one (changedFiles came back non-empty).
    const fixedLine = lines.find((l) => l.includes("security.missing-headers:1"));
    const outstandingLine = lines.find((l) => l.includes("No row-level security policy"));

    // Fixed: marked done, no remediation-effort label (nothing left to act on).
    expect(fixedLine).toContain("✅");
    expect(fixedLine).not.toMatch(/auto-fixable|guided fix|needs a decision/);
    // Outstanding: marked open, and the remediation effort is spelled out in
    // plain English rather than a bare "red"/"yellow"/"green" word that could
    // clash with the (separate-axis) severity dot next to it.
    expect(outstandingLine).toContain("⬜");
    expect(outstandingLine).toMatch(/auto-fixable|guided fix|needs a decision/);
  });

  it("adds an upgrade nudge next to an AI-only-fixable finding when showUpgradeNudge is set (free-tier account)", async () => {
    runScanMock.mockResolvedValue({
      findings: [
        // Deterministically fixable — never gets the nudge, a subscription
        // wouldn't unlock anything here that isn't already free.
        finding("security.missing-headers", "security.missing-headers:1", true),
        // Only fixable via the paid LLM path (checkId is in LLM_FIXABLE_CHECK_IDS).
        finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false),
      ],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false, showUpgradeNudge: true });

    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("theslopstopper.com/#pricing");

    // finding()'s title is just the id passed in, so each line is findable by it.
    const nPlusOneLine = prBody.split("\n").find((line) => line.includes("reliability.n-plus-one-query:1"));
    expect(nPlusOneLine).toContain("want this fixed too?");

    // The deterministically-fixable finding's line must NOT carry the nudge
    // — a subscription doesn't unlock anything there that isn't already free.
    const headersLine = prBody.split("\n").find((line) => line.includes("security.missing-headers:1"));
    expect(headersLine).toBeDefined();
    expect(headersLine).not.toContain("want this fixed too?");
  });

  it("omits the upgrade nudge entirely when showUpgradeNudge isn't set, even for an AI-only-fixable finding", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false });

    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).not.toContain("want this fixed too?");
  });

  it("posts AI-fix questions for findings the model declined with a question", async () => {
    runScanMock.mockResolvedValue({
      findings: [
        finding("security.missing-headers", "security.missing-headers:1", true),
        finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false),
      ],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [
        {
          checkId: "reliability.n-plus-one-query",
          findingId: "reliability.n-plus-one-query:1",
          files: [],
          applied: false,
          skipped: true,
          reason: "Which ORM is this?",
          declineNeedsHumanInput: true,
        },
      ],
      changedFiles: [],
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(postLlmFixQuestionsMock).toHaveBeenCalledWith(
      expect.objectContaining({ token: "t", owner: "acme", repo: "widgets", prNumber: 9, accountId: 7 }),
    );
    // A pure decline with no changed files shouldn't bill the account.
    expect(recordUsageMock).not.toHaveBeenCalled();
  });

  it("opens a placeholder PR with no diff when nothing is fixable but the model raised a real question", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [
        {
          checkId: "reliability.n-plus-one-query",
          findingId: "reliability.n-plus-one-query:1",
          files: [],
          applied: false,
          skipped: true,
          reason: "Which ORM is this?",
          declineNeedsHumanInput: true,
        },
      ],
      changedFiles: [],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(true);
    expect(result.filesChanged).toEqual([]);
    expect(result.llmFixesIncluded).toBe(false);
    expect(createFixPullRequestMock).toHaveBeenCalledWith(expect.objectContaining({ files: [], allowEmpty: true }));
    expect(postLlmFixQuestionsMock).toHaveBeenCalledWith(expect.objectContaining({ token: "t", owner: "acme", repo: "widgets", prNumber: 9, accountId: 7 }));
    // No file changes at all — never bill for this run.
    expect(recordUsageMock).not.toHaveBeenCalled();

    // The full-results section belongs on this placeholder PR too — it's a
    // real PR a reviewer might land on same as any other.
    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("Full scan results");
    expect(prBody).toContain("https://theslopstopper.com/report/acme/widgets");
  });

  it("still opens no PR at all when nothing is fixable and nothing is question-worthy either (a structural skip, not a real decline)", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [
        {
          checkId: "reliability.n-plus-one-query",
          findingId: "reliability.n-plus-one-query:1",
          files: ["big.py"],
          applied: false,
          skipped: true,
          reason: "big.py is too large for an automatic fix — edit manually",
          // declineNeedsHumanInput deliberately absent — a structural
          // guardrail skip, not a genuine question a human could answer.
        },
      ],
      changedFiles: [],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(false);
    expect(createFixPullRequestMock).not.toHaveBeenCalled();
    expect(postLlmFixQuestionsMock).not.toHaveBeenCalled();
  });

  it("regenerates package-lock.json when a fix changes package.json and the repo has a lockfile", async () => {
    const readFile = vi.fn(async (path: string) => (path === "package-lock.json" ? '{"lockfileVersion":3}' : undefined));
    readRepoFromGitHubMock.mockResolvedValue({ repo: { readFile } });
    runScanMock.mockResolvedValue({
      findings: [finding("security.dependency-cves", "security.dependency-cves:1", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [{ checkId: "security.dependency-cves", findingId: "security.dependency-cves:1", files: ["package.json"], applied: true, skipped: false }],
      changedFiles: [{ path: "package.json", newContent: '{"overrides":{"sharp":"^0.35.3"}}' }],
    });
    regenerateLockfileMock.mockResolvedValue({ packageLockContent: '{"lockfileVersion":3,"regenerated":true}' });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(regenerateLockfileMock).toHaveBeenCalledWith('{"overrides":{"sharp":"^0.35.3"}}', '{"lockfileVersion":3}');
    expect(result.filesChanged.sort()).toEqual(["package-lock.json", "package.json"]);
    const filesCommitted = createFixPullRequestMock.mock.calls[0][0].files as Array<{ path: string; newContent: string }>;
    expect(filesCommitted.find((f) => f.path === "package-lock.json")?.newContent).toBe('{"lockfileVersion":3,"regenerated":true}');
    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).not.toContain("couldn't be regenerated");
  });

  it("still opens the PR with a warning note when lockfile regeneration fails, instead of dropping the fix", async () => {
    const readFile = vi.fn(async (path: string) => (path === "package-lock.json" ? '{"lockfileVersion":3}' : undefined));
    readRepoFromGitHubMock.mockResolvedValue({ repo: { readFile } });
    runScanMock.mockResolvedValue({
      findings: [finding("security.dependency-cves", "security.dependency-cves:1", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeLlmFixesForPRMock.mockResolvedValue({
      fixResults: [{ checkId: "security.dependency-cves", findingId: "security.dependency-cves:1", files: ["package.json"], applied: true, skipped: false }],
      changedFiles: [{ path: "package.json", newContent: '{"overrides":{"sharp":"^0.35.3"}}' }],
    });
    regenerateLockfileMock.mockResolvedValue({ error: "spawn npm ENOENT" });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(true);
    expect(result.filesChanged).toEqual(["package.json"]);
    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("couldn't be regenerated");
    expect(prBody).toContain("npm install");
    // The raw npm error goes to the server log (see logWarn below), not the
    // PR body — a wall of npm's own internals isn't actionable for a reviewer.
    expect(prBody).not.toContain("spawn npm ENOENT");
  });

  it("includes an applied test-writing fix in the PR, billing, and AI-fix summary", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("functional.missing-test-coverage", "functional.missing-test-coverage:no-tests:npm", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    writeTestSuiteFixMock.mockResolvedValue({
      fixResult: { checkId: "functional.missing-test-coverage", findingId: "functional.missing-test-coverage:no-tests:npm", files: ["src/api/list.test.ts"], applied: true, skipped: false, costUsd: 0.05 },
      changedFiles: [{ path: "src/api/list.test.ts", newContent: "test content" }],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(true);
    expect(result.filesChanged).toEqual(["src/api/list.test.ts"]);
    expect(recordUsageMock).toHaveBeenCalledWith(7, "llm_fix", 0.05);
    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("AI-generated fixes");
    expect(prBody).toContain("src/api/list.test.ts");
  });

  it("passes the same shared budget object to writeTestSuiteFix as computeLlmFixesForPR", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("functional.missing-test-coverage", "functional.missing-test-coverage:no-tests:npm", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(writeTestSuiteFixMock).toHaveBeenCalledTimes(1);
    const budgetArg = writeTestSuiteFixMock.mock.calls[0][3];
    expect(budgetArg).toBeDefined();
    expect(typeof budgetArg.hasBudget).toBe("function");
  });

  it("still opens no PR when the test-writing fix declines and nothing else is fixable", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("functional.missing-test-coverage", "functional.missing-test-coverage:no-tests:npm", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    writeTestSuiteFixMock.mockResolvedValue({
      fixResult: {
        checkId: "functional.missing-test-coverage",
        findingId: "functional.missing-test-coverage:no-tests:npm",
        files: [],
        applied: false,
        skipped: true,
        reason: "no test framework dependency found",
      },
      changedFiles: [],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(false);
    expect(recordUsageMock).not.toHaveBeenCalled();
  });

  it("includes applied coverage-report-analysis test fixes in the PR, billing, and AI-fix summary", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("functional.coverage-report-analysis", "functional.coverage-report-analysis:flagged-untested:src/api/list.ts", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    writeCoverageTestFixesMock.mockResolvedValue({
      fixResults: [
        { checkId: "functional.coverage-report-analysis", findingId: "functional.coverage-report-analysis:flagged-untested:src/api/list.ts", files: ["src/api/list.test.ts"], applied: true, skipped: false, costUsd: 0.04 },
      ],
      changedFiles: [{ path: "src/api/list.test.ts", newContent: "test content" }],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(true);
    expect(result.filesChanged).toEqual(["src/api/list.test.ts"]);
    expect(recordUsageMock).toHaveBeenCalledWith(7, "llm_fix", 0.04);
    const prBody = createFixPullRequestMock.mock.calls[0][0].body as string;
    expect(prBody).toContain("AI-generated fixes");
    expect(prBody).toContain("src/api/list.test.ts");
  });

  it("passes the same shared budget object to writeCoverageTestFixes as computeLlmFixesForPR", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("functional.coverage-report-analysis", "functional.coverage-report-analysis:flagged-untested:src/api/list.ts", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(writeCoverageTestFixesMock).toHaveBeenCalledTimes(1);
    const budgetArg = writeCoverageTestFixesMock.mock.calls[0][3];
    expect(budgetArg).toBeDefined();
    expect(typeof budgetArg.hasBudget).toBe("function");
  });

  it("still opens no PR when the coverage test fix declines (non-question-worthy) and nothing else is fixable", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("functional.coverage-report-analysis", "functional.coverage-report-analysis:flagged-untested:src/api/list.ts", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    writeCoverageTestFixesMock.mockResolvedValue({
      fixResults: [
        {
          checkId: "functional.coverage-report-analysis",
          findingId: "functional.coverage-report-analysis:flagged-untested:src/api/list.ts",
          files: [],
          applied: false,
          skipped: true,
          reason: "src/api/list.ts not found",
        },
      ],
      changedFiles: [],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(result.opened).toBe(false);
    expect(recordUsageMock).not.toHaveBeenCalled();
  });

  it("doesn't attempt lockfile regeneration when package.json wasn't touched", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("security.missing-headers", "security.missing-headers:1", true)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });
    computeFixesForPRMock.mockResolvedValue({ fixResults: [], changedFiles: [{ path: "next.config.js", newContent: "x" }] });

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: false });

    expect(regenerateLockfileMock).not.toHaveBeenCalled();
  });

  it("doesn't attempt the LLM path at all when includeLlmFixes is true but no accountId is given", async () => {
    runScanMock.mockResolvedValue({
      findings: [finding("reliability.n-plus-one-query", "reliability.n-plus-one-query:1", false)],
      skipped: [],
      intake: {},
      passiveSignals: {},
      uncoveredProjects: [],
    });

    const result = await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true });

    expect(computeLlmFixesForPRMock).not.toHaveBeenCalled();
    expect(result.opened).toBe(false);
  });

  it("caps how many findings it attempts per PR at 12, even when more are eligible and quota allows it", async () => {
    const manyFindings = Array.from({ length: 15 }, (_, i) => finding("reliability.n-plus-one-query", `reliability.n-plus-one-query:${i}`, false));
    runScanMock.mockResolvedValue({ findings: manyFindings, skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    getEntitlementMock.mockResolvedValue({
      tier: "team",
      limits: { llm_fix: 200, agent_test: 50 },
      used: { llm_fix: 0, agent_test: 0 },
      remaining: { llm_fix: 200, agent_test: 50 }, // plenty of quota left — the cap, not quota, should bind here
      spentUsd: { llm_fix: 0, agent_test: 0 },
    });
    computeLlmFixesForPRMock.mockImplementation(async (eligible: Array<{ checkId: string; id: string }>) => ({
      fixResults: eligible.map((f) => ({ checkId: f.checkId, findingId: f.id, files: [], applied: false, skipped: true, reason: "declined" })),
      changedFiles: [],
    }));

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(computeLlmFixesForPRMock.mock.calls[0][0]).toHaveLength(12);
  });

  it("also caps attempts at whatever's left in the monthly quota when that's smaller than the usual per-PR cap", async () => {
    const manyFindings = Array.from({ length: 15 }, (_, i) => finding("reliability.n-plus-one-query", `reliability.n-plus-one-query:${i}`, false));
    runScanMock.mockResolvedValue({ findings: manyFindings, skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    getEntitlementMock.mockResolvedValue({
      tier: "pro",
      limits: { llm_fix: 60, agent_test: 15 },
      used: { llm_fix: 57, agent_test: 0 },
      remaining: { llm_fix: 3, agent_test: 15 }, // fewer than the 12-per-PR cap
      spentUsd: { llm_fix: 8, agent_test: 0 },
    });
    computeLlmFixesForPRMock.mockImplementation(async (eligible: Array<{ checkId: string; id: string }>) => ({
      fixResults: eligible.map((f) => ({ checkId: f.checkId, findingId: f.id, files: [], applied: false, skipped: true, reason: "declined" })),
      changedFiles: [],
    }));

    await computeFixPR({ token: "t", owner: "acme", repoName: "widgets", includeLlmFixes: true, accountId: 7 });

    expect(computeLlmFixesForPRMock.mock.calls[0][0]).toHaveLength(3);
  });
});
