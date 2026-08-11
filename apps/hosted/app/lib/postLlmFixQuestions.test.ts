import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FixResult } from "@readiness/scanner";

const postIssueCommentMock = vi.fn();
vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return { ...actual, postIssueComment: postIssueCommentMock };
});

const createPendingQuestionMock = vi.fn();
vi.mock("./pendingQuestions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pendingQuestions.js")>();
  return { ...actual, createPendingQuestion: createPendingQuestionMock };
});

const { postLlmFixQuestions } = await import("./postLlmFixQuestions.js");

function declinedResult(overrides: Partial<FixResult> = {}): FixResult {
  return {
    checkId: "security.dependency-cves",
    findingId: "security.dependency-cves:abc123",
    files: ["package.json"],
    applied: false,
    skipped: true,
    reason: "Which workspace package actually declares postcss?",
    declineNeedsHumanInput: true,
    ...overrides,
  };
}

describe("postLlmFixQuestions", () => {
  beforeEach(() => {
    postIssueCommentMock.mockReset().mockResolvedValue({ commentId: 555, commentUrl: "https://github.com/acme/widgets/pull/7#issuecomment-555" });
    createPendingQuestionMock.mockReset().mockResolvedValue(undefined);
  });

  it("posts a question comment and records a pending question for a model-declined finding", async () => {
    await postLlmFixQuestions({
      token: "ghs_test",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      accountId: 42,
      llmFixResults: [declinedResult()],
    });

    expect(postIssueCommentMock).toHaveBeenCalledTimes(1);
    const postedBody = postIssueCommentMock.mock.calls[0][0].body as string;
    expect(postedBody).toContain("security.dependency-cves");
    expect(postedBody).toContain("Which workspace package actually declares postcss?");
    expect(postedBody).toMatch(/<!-- readiness-question:.+ -->/);
    // The only interactive control GitHub comments actually support — see
    // lib/dismissCheckbox.ts.
    expect(postedBody).toContain("- [ ] No change needed — dismiss this finding");

    expect(createPendingQuestionMock).toHaveBeenCalledTimes(1);
    expect(createPendingQuestionMock.mock.calls[0][0]).toMatchObject({
      accountId: 42,
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      findingId: "security.dependency-cves:abc123",
      commentId: 555,
    });
  });

  it("single-question comment has no ordinal and doesn't tell users to Quote reply (GitHub strips the marker from it, found live)", async () => {
    await postLlmFixQuestions({
      token: "t",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      accountId: 42,
      llmFixResults: [declinedResult()],
    });

    const postedBody = postIssueCommentMock.mock.calls[0][0].body as string;
    expect(postedBody).not.toContain("Quote reply");
    expect(postedBody).not.toMatch(/\(\d+ of \d+\)/);
  });

  it("numbers each question and tells users to tag their reply with its number when there's more than one open on the same PR", async () => {
    await postLlmFixQuestions({
      token: "t",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      accountId: 42,
      llmFixResults: [declinedResult({ checkId: "first", findingId: "first:1" }), declinedResult({ checkId: "second", findingId: "second:1" })],
    });

    expect(postIssueCommentMock).toHaveBeenCalledTimes(2);
    const firstBody = postIssueCommentMock.mock.calls[0][0].body as string;
    const secondBody = postIssueCommentMock.mock.calls[1][0].body as string;

    expect(firstBody).toContain("(1 of 2)");
    expect(secondBody).toContain("(2 of 2)");
    expect(firstBody).toContain("Reply starting with `1:`");
    expect(secondBody).toContain("Reply starting with `2:`");
    expect(firstBody).not.toContain("Quote reply");

    expect(createPendingQuestionMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ findingId: "first:1", questionNumber: 1 }));
    expect(createPendingQuestionMock).toHaveBeenNthCalledWith(2, expect.objectContaining({ findingId: "second:1", questionNumber: 2 }));
  });

  it("skips findings that weren't declined by the model itself (structural guardrail skips)", async () => {
    await postLlmFixQuestions({
      token: "t",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      accountId: 42,
      llmFixResults: [
        { checkId: "x", findingId: "x:1", files: ["a.ts"], applied: false, skipped: true, reason: "a.ts is too large for an automatic fix — edit manually" },
        { checkId: "y", findingId: "y:1", files: [], applied: false, skipped: true, reason: "fix budget for this PR reached — remaining findings left for manual review" },
        { checkId: "z", findingId: "z:1", files: ["b.ts"], applied: true, skipped: false },
      ],
    });

    expect(postIssueCommentMock).not.toHaveBeenCalled();
    expect(createPendingQuestionMock).not.toHaveBeenCalled();
  });

  it("caps at 5 questions per PR", async () => {
    const results = Array.from({ length: 8 }, (_, i) => declinedResult({ checkId: `check-${i}`, findingId: `check-${i}:1` }));

    await postLlmFixQuestions({ token: "t", owner: "acme", repo: "widgets", prNumber: 7, accountId: 42, llmFixResults: results });

    expect(postIssueCommentMock).toHaveBeenCalledTimes(5);
  });

  it("logs and continues when posting one question fails, rather than aborting the rest", async () => {
    postIssueCommentMock.mockReset().mockRejectedValueOnce(new Error("GitHub API 500")).mockResolvedValueOnce({ commentId: 2, commentUrl: "url" });

    await postLlmFixQuestions({
      token: "t",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      accountId: 42,
      llmFixResults: [declinedResult({ checkId: "first", findingId: "first:1" }), declinedResult({ checkId: "second", findingId: "second:1" })],
    });

    expect(postIssueCommentMock).toHaveBeenCalledTimes(2);
    expect(createPendingQuestionMock).toHaveBeenCalledTimes(1);
  });
});
