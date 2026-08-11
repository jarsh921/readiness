import { randomBytes } from "node:crypto";
import { sql } from "./db";

export interface PendingQuestion {
  id: number;
  accountId: number;
  owner: string;
  repo: string;
  prNumber: number;
  findingId: string;
  commentId: number;
  marker: string;
  /** The "N" in the comment's visible "N of M" — the primary way a reply gets matched back to this question (see lib/replyTags.ts). */
  questionNumber: number;
  createdAt: Date;
  /** Set once dismissed via the checkbox (lib/dismissCheckbox.ts) — null while still open. Kept (not deleted) so unchecking the box can look this row back up to undo. A question resolved by being *answered* instead is deleted outright (resolvePendingQuestion), so it never reaches this state. */
  resolvedAt: Date | null;
}

// id/account_id/comment_id are BIGINT/BIGSERIAL — come back as strings from
// the Neon driver, same gotcha fixed in accounts.ts/scans.ts. pr_number and
// question_number are plain INTEGERs (real numbers already).
interface PendingQuestionRow {
  id: string;
  account_id: string;
  owner: string;
  repo: string;
  pr_number: number;
  finding_id: string;
  comment_id: string;
  marker: string;
  question_number: number;
  created_at: string;
  resolved_at: string | null;
}

const PENDING_QUESTION_COLUMNS = "id, account_id, owner, repo, pr_number, finding_id, comment_id, marker, question_number, created_at, resolved_at";

function toPendingQuestion(row: PendingQuestionRow): PendingQuestion {
  return {
    id: Number(row.id),
    accountId: Number(row.account_id),
    owner: row.owner,
    repo: row.repo,
    prNumber: row.pr_number,
    findingId: row.finding_id,
    commentId: Number(row.comment_id),
    marker: row.marker,
    questionNumber: row.question_number,
    createdAt: new Date(row.created_at),
    resolvedAt: row.resolved_at ? new Date(row.resolved_at) : null,
  };
}

/** Short, URL/markdown-safe, and distinct enough that a false-positive substring match elsewhere in a comment is effectively impossible. */
export function createQuestionMarker(): string {
  return randomBytes(9).toString("base64url");
}

export async function createPendingQuestion(input: {
  accountId: number;
  owner: string;
  repo: string;
  prNumber: number;
  findingId: string;
  commentId: number;
  marker: string;
  questionNumber: number;
}): Promise<void> {
  await sql()(
    `INSERT INTO pending_llm_fix_questions (account_id, owner, repo, pr_number, finding_id, comment_id, marker, question_number)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [input.accountId, input.owner, input.repo, input.prNumber, input.findingId, input.commentId, input.marker, input.questionNumber],
  );
}

/**
 * Oldest first — used both to display "N of M" in posting order and as the
 * last-resort match when a reply has no parseable question number at all
 * and only one question is open (see the webhook route's matching logic).
 * Excludes questions dismissed via the checkbox (resolved_at set) — those
 * shouldn't be reopenable by just replying, only by unchecking the box.
 */
export async function findPendingQuestionsForPR(owner: string, repo: string, prNumber: number): Promise<PendingQuestion[]> {
  const rows = (await sql()(
    `SELECT ${PENDING_QUESTION_COLUMNS} FROM pending_llm_fix_questions
     WHERE owner = $1 AND repo = $2 AND pr_number = $3 AND resolved_at IS NULL ORDER BY created_at ASC`,
    [owner, repo, prNumber],
  )) as PendingQuestionRow[];
  return rows.map(toPendingQuestion);
}

/** For a question resolved by being *answered* (fix applied or declined) — there's nothing left to undo, so the row is dropped entirely rather than kept like a checkbox dismissal (dismissPendingQuestion). */
export async function resolvePendingQuestion(id: number): Promise<void> {
  await sql()(`DELETE FROM pending_llm_fix_questions WHERE id = $1`, [id]);
}

/** The checkbox was just checked — kept (not deleted) so unchecking can find it again to undo. */
export async function dismissPendingQuestion(id: number): Promise<void> {
  await sql()(`UPDATE pending_llm_fix_questions SET resolved_at = now() WHERE id = $1`, [id]);
}

/** The checkbox was unchecked after a prior dismissal — reopens the question for both future scans and replies. */
export async function undismissPendingQuestion(id: number): Promise<void> {
  await sql()(`UPDATE pending_llm_fix_questions SET resolved_at = NULL WHERE id = $1`, [id]);
}

/**
 * Looks a pending question up by the GitHub comment it was posted as —
 * comment_id uniquely identifies one question, unlike owner/repo/prNumber
 * which can have several open at once. Used by the webhook's
 * issue_comment.edited handler: checking (or unchecking) the "dismiss this
 * finding" checkbox on a question comment edits that exact comment, and the
 * edit payload only carries the comment id, not which question it was.
 * Deliberately not filtered by resolved_at — needs to find a
 * checkbox-dismissed row too, so unchecking it can be matched back.
 */
export async function findPendingQuestionByCommentId(commentId: number): Promise<PendingQuestion | undefined> {
  const rows = (await sql()(
    `SELECT ${PENDING_QUESTION_COLUMNS} FROM pending_llm_fix_questions WHERE comment_id = $1`,
    [commentId],
  )) as PendingQuestionRow[];
  return rows[0] ? toPendingQuestion(rows[0]) : undefined;
}
