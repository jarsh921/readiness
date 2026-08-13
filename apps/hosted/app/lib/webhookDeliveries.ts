import { sql } from "./db";

/**
 * Claims a GitHub webhook delivery ID (the `X-GitHub-Delivery` header) so a
 * duplicate delivery of the same event — confirmed live: Vercel logs showed
 * two near-simultaneous POST /api/github/webhook hits for a single push,
 * which raced to open two separate fix PRs from the same trigger — is
 * detected and skipped instead of processed twice. Returns true the first
 * time a given ID is seen, false on every subsequent claim attempt for the
 * same ID.
 */
export async function claimWebhookDelivery(deliveryId: string): Promise<boolean> {
  const rows = (await sql()(`INSERT INTO webhook_deliveries (delivery_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING delivery_id`, [
    deliveryId,
  ])) as Array<{ delivery_id: string }>;
  return rows.length > 0;
}
