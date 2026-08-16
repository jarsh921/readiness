import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Finding } from "@readiness/core";

const findOpenFindingsIssueMock = vi.fn();
const createFindingsIssueMock = vi.fn();
const postIssueCommentMock = vi.fn();

vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    findOpenFindingsIssue: findOpenFindingsIssueMock,
    createFindingsIssue: createFindingsIssueMock,
    postIssueComment: postIssueCommentMock,
  };
});

const { computeFindingsIssue } = await import("./computeFindingsIssue.js");
const { FINDINGS_ISSUE_MARKER } = await import("@readiness/scanner");

function finding(id: string, severity: Finding["severity"] = 6): Finding {
  return {
    id,
    checkId: "reliability.missing-ci-pipeline",
    domain: "reliability",
    title: id,
    detail: "x",
    severity,
    confidence: 1,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "x", fixAvailable: false },
  };
}

describe("computeFindingsIssue", () => {
  beforeEach(() => {
    findOpenFindingsIssueMock.mockReset().mockResolvedValue(undefined);
    createFindingsIssueMock.mockReset().mockResolvedValue({ issueUrl: "https://github.com/acme/widgets/issues/1", number: 1 });
    postIssueCommentMock.mockReset().mockResolvedValue({ commentId: 1, commentUrl: "https://github.com/acme/widgets/issues/1#issuecomment-1" });
  });

  it("does nothing when there are no findings", async () => {
    const result = await computeFindingsIssue({ token: "t", owner: "acme", repoName: "widgets", findings: [] });

    expect(result).toEqual({ opened: false, reused: false });
    expect(findOpenFindingsIssueMock).not.toHaveBeenCalled();
    expect(createFindingsIssueMock).not.toHaveBeenCalled();
  });

  it("opens a new issue with the hidden marker and the findings summary when none is already open", async () => {
    const result = await computeFindingsIssue({ token: "t", owner: "acme", repoName: "widgets", findings: [finding("a"), finding("b")] });

    expect(result).toEqual({ opened: true, reused: false, issueUrl: "https://github.com/acme/widgets/issues/1" });
    expect(createFindingsIssueMock).toHaveBeenCalledTimes(1);
    const call = createFindingsIssueMock.mock.calls[0][0];
    expect(call.title).toBe("SlopStopper: 2 production-readiness findings");
    expect(call.body).toContain(FINDINGS_ISSUE_MARKER);
    expect(call.body).toContain("read-only mode, no code changes or pull requests");
  });

  it("singularizes the title for exactly one finding", async () => {
    await computeFindingsIssue({ token: "t", owner: "acme", repoName: "widgets", findings: [finding("a")] });

    expect(createFindingsIssueMock.mock.calls[0][0].title).toBe("SlopStopper: 1 production-readiness finding");
  });

  it("reuses an already-open findings issue without opening a duplicate", async () => {
    findOpenFindingsIssueMock.mockResolvedValue({
      issueUrl: "https://github.com/acme/widgets/issues/3",
      number: 3,
      body: `${FINDINGS_ISSUE_MARKER}\nFull scan results — 80% readiness, 2 findings`,
    });

    const result = await computeFindingsIssue({ token: "t", owner: "acme", repoName: "widgets", findings: [finding("a"), finding("b")] });

    expect(result).toEqual({ opened: false, reused: true, issueUrl: "https://github.com/acme/widgets/issues/3" });
    expect(createFindingsIssueMock).not.toHaveBeenCalled();
  });

  it("does not post an update comment when the readiness score and finding count are unchanged", async () => {
    // Real computeReadinessScore output for two severity-6/confidence-1/
    // applicability-1/yellow-tier findings — verified directly against
    // @readiness/scoring rather than guessed, since parseScanSummary must
    // match this exactly to take the "unchanged" branch.
    findOpenFindingsIssueMock.mockResolvedValue({
      issueUrl: "https://github.com/acme/widgets/issues/3",
      number: 3,
      body: `${FINDINGS_ISSUE_MARKER}\nFull scan results — 40% readiness, 2 findings`,
    });

    const result = await computeFindingsIssue({ token: "t", owner: "acme", repoName: "widgets", findings: [finding("a", 6), finding("b", 6)] });

    expect(result).toEqual({ opened: false, reused: true, issueUrl: "https://github.com/acme/widgets/issues/3" });
    expect(postIssueCommentMock).not.toHaveBeenCalled();
  });

  it("posts an update comment when the findings picture changed since the existing issue opened", async () => {
    findOpenFindingsIssueMock.mockResolvedValue({
      issueUrl: "https://github.com/acme/widgets/issues/3",
      number: 3,
      body: `${FINDINGS_ISSUE_MARKER}\nFull scan results — 10% readiness, 99 findings`,
    });

    const result = await computeFindingsIssue({ token: "t", owner: "acme", repoName: "widgets", findings: [finding("a"), finding("b")] });

    expect(result).toEqual({ opened: false, reused: true, issueUrl: "https://github.com/acme/widgets/issues/3" });
    expect(postIssueCommentMock).toHaveBeenCalledTimes(1);
    const call = postIssueCommentMock.mock.calls[0][0];
    expect(call.prNumber).toBe(3);
    expect(call.body).toContain("🔄 Updated scan results");
  });

  it("does not throw when posting the update comment fails — best-effort, same posture as computeFixPR.ts", async () => {
    findOpenFindingsIssueMock.mockResolvedValue({
      issueUrl: "https://github.com/acme/widgets/issues/3",
      number: 3,
      body: `${FINDINGS_ISSUE_MARKER}\nFull scan results — 10% readiness, 99 findings`,
    });
    postIssueCommentMock.mockRejectedValue(new Error("network error"));

    const result = await computeFindingsIssue({ token: "t", owner: "acme", repoName: "widgets", findings: [finding("a")] });

    expect(result.reused).toBe(true);
  });
});
