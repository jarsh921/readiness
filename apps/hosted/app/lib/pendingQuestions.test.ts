import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const {
  createPendingQuestion,
  findPendingQuestionsForPR,
  findPendingQuestionByCommentId,
  resolvePendingQuestion,
  dismissPendingQuestion,
  undismissPendingQuestion,
} = await import("./pendingQuestions.js");

const ROW = {
  id: "1",
  account_id: "7",
  owner: "acme",
  repo: "widgets",
  pr_number: 3,
  finding_id: "security.dependency-cves:xyz",
  comment_id: "555",
  marker: "abcDEF123",
  question_number: 1,
  created_at: "2026-08-01T00:00:00Z",
  resolved_at: null,
};

describe("pendingQuestions", () => {
  beforeEach(() => {
    queryMock.mockReset().mockResolvedValue([]);
  });

  it("createPendingQuestion inserts every field", async () => {
    await createPendingQuestion({
      accountId: 7,
      owner: "acme",
      repo: "widgets",
      prNumber: 3,
      findingId: "security.dependency-cves:xyz",
      commentId: 555,
      marker: "abcDEF123",
      questionNumber: 1,
    });

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO pending_llm_fix_questions"), [
      7,
      "acme",
      "widgets",
      3,
      "security.dependency-cves:xyz",
      555,
      "abcDEF123",
      1,
    ]);
  });

  it("findPendingQuestionsForPR only returns still-open questions (resolved_at IS NULL)", async () => {
    queryMock.mockResolvedValueOnce([ROW]);

    const questions = await findPendingQuestionsForPR("acme", "widgets", 3);

    expect(questions).toEqual([expect.objectContaining({ id: 1, findingId: "security.dependency-cves:xyz", resolvedAt: null })]);
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("AND resolved_at IS NULL"), ["acme", "widgets", 3]);
  });

  it("findPendingQuestionByCommentId doesn't filter by resolved_at, so a dismissed row is still found", async () => {
    queryMock.mockResolvedValueOnce([{ ...ROW, resolved_at: "2026-08-02T00:00:00Z" }]);

    const question = await findPendingQuestionByCommentId(555);

    expect(question).toEqual(expect.objectContaining({ resolvedAt: new Date("2026-08-02T00:00:00Z") }));
    const [sqlText] = queryMock.mock.calls[0];
    expect(sqlText).not.toContain("resolved_at IS NULL");
  });

  it("findPendingQuestionByCommentId returns undefined when no row matches", async () => {
    queryMock.mockResolvedValueOnce([]);
    expect(await findPendingQuestionByCommentId(999)).toBeUndefined();
  });

  it("resolvePendingQuestion deletes the row outright (used when a question is answered, not dismissed)", async () => {
    await resolvePendingQuestion(1);
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM pending_llm_fix_questions WHERE id = $1"), [1]);
  });

  it("dismissPendingQuestion sets resolved_at instead of deleting", async () => {
    await dismissPendingQuestion(1);
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("SET resolved_at = now()"), [1]);
  });

  it("undismissPendingQuestion clears resolved_at back to NULL", async () => {
    await undismissPendingQuestion(1);
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("SET resolved_at = NULL"), [1]);
  });
});
