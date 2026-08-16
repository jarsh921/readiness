import { sql } from "./db";

export type FixMode = "pr" | "issue";

/** Sets (or replaces) what attemptAutoFixPR does with a webhook-triggered scan's findings for this repo. */
export async function setFixMode(owner: string, repo: string, mode: FixMode): Promise<void> {
  await sql()(
    `INSERT INTO repo_fix_modes (owner, repo, mode) VALUES ($1, $2, $3)
     ON CONFLICT (owner, repo) DO UPDATE SET mode = excluded.mode, updated_at = now()`,
    [owner, repo, mode],
  );
}

/** The repo's saved fix mode — defaults to "pr" (today's existing behavior) when nothing's been set. */
export async function getFixMode(owner: string, repo: string): Promise<FixMode> {
  const rows = (await sql()(`SELECT mode FROM repo_fix_modes WHERE owner = $1 AND repo = $2`, [owner, repo])) as Array<{ mode: FixMode }>;
  return rows[0]?.mode ?? "pr";
}
