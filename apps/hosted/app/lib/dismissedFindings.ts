import { sql } from "./db";

/** Records a finding as reviewed and confirmed to need no action. Idempotent — dismissing an already-dismissed finding is a no-op. */
export async function createDismissal(owner: string, repo: string, findingId: string): Promise<void> {
  await sql()(
    `INSERT INTO dismissed_findings (owner, repo, finding_id) VALUES ($1, $2, $3)
     ON CONFLICT (owner, repo, finding_id) DO NOTHING`,
    [owner, repo, findingId],
  );
}

/** Undoes a dismissal ("Undo" in PunchList.tsx). A no-op if it was never dismissed (or already undone). */
export async function removeDismissal(owner: string, repo: string, findingId: string): Promise<void> {
  await sql()(`DELETE FROM dismissed_findings WHERE owner = $1 AND repo = $2 AND finding_id = $3`, [owner, repo, findingId]);
}

/**
 * Every dismissed finding id for a repo — the single lookup every
 * finding-surfacing path (api/scan/route.ts, webhook/route.ts,
 * lib/computeFixPR.ts) checks before showing, scoring, or attempting to fix
 * a finding for a GitHub-connected repo.
 */
export async function getDismissedFindingIds(owner: string, repo: string): Promise<Set<string>> {
  const rows = (await sql()(`SELECT finding_id FROM dismissed_findings WHERE owner = $1 AND repo = $2`, [owner, repo])) as Array<{
    finding_id: string;
  }>;
  return new Set(rows.map((r) => r.finding_id));
}
