import { sql } from "./db";

/** Sets (or replaces) the deployed URL a webhook-triggered scan crawls automatically for this repo. */
export async function setLiveUrl(owner: string, repo: string, liveUrl: string): Promise<void> {
  await sql()(
    `INSERT INTO repo_live_urls (owner, repo, live_url) VALUES ($1, $2, $3)
     ON CONFLICT (owner, repo) DO UPDATE SET live_url = excluded.live_url, updated_at = now()`,
    [owner, repo, liveUrl],
  );
}

/** Stops automatic scans from crawling a live URL for this repo. A no-op if none was set. */
export async function removeLiveUrl(owner: string, repo: string): Promise<void> {
  await sql()(`DELETE FROM repo_live_urls WHERE owner = $1 AND repo = $2`, [owner, repo]);
}

/** The repo's saved live URL, or undefined if none is set — the webhook route checks this before every automatic scan. */
export async function getLiveUrl(owner: string, repo: string): Promise<string | undefined> {
  const rows = (await sql()(`SELECT live_url FROM repo_live_urls WHERE owner = $1 AND repo = $2`, [owner, repo])) as Array<{ live_url: string }>;
  return rows[0]?.live_url;
}
