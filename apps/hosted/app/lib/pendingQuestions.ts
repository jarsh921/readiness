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
  createdAt: Date;
}

// id/account_id/comment_id are BIGINT/BIGSERIAL — come back as strings from
// the Neon driver, same gotcha fixed in accounts.ts/scans.ts. pr_number is a
// plain INTEGER (real number already).
interface PendingQuestionRow {
  id: string;
  account_id: string;
  owner: string;
  repo: string;
  pr_number: number;
  finding_id: string;
  comment_id: string;
  marker: string;
  created_at: string;
}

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
    createdAt: new Date(row.created_at),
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
}): Promise<void> {
  await sql()(
    `INSERT INTO pending_llm_fix_questions (account_id, owner, repo, pr_number, finding_id, comment_id, marker)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [input.accountId, input.owner, input.repo, input.prNumber, input.findingId, input.commentId, input.marker],
  );
}

/** Oldest first — the fallback-match order when a reply doesn't quote a specific question's marker (see the webhook route's matching logic). */
export async function findPendingQuestionsForPR(owner: string, repo: string, prNumber: number): Promise<PendingQuestion[]> {
  const rows = (await sql()(
    `SELECT id, account_id, owner, repo, pr_number, finding_id, comment_id, marker, created_at
     FROM pending_llm_fix_questions WHERE owner = $1 AND repo = $2 AND pr_number = $3 ORDER BY created_at ASC`,
    [owner, repo, prNumber],
  )) as PendingQuestionRow[];
  return rows.map(toPendingQuestion);
}

export async function resolvePendingQuestion(id: number): Promise<void> {
  await sql()(`DELETE FROM pending_llm_fix_questions WHERE id = $1`, [id]);
}
