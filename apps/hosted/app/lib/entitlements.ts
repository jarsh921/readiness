import { sql } from "./db";

export type Tier = "free" | "pro" | "team";
export type UsageKind = "llm_fix" | "agent_test";

/**
 * First-pass numbers sized against real observed costs (LLM-fix: $0.17 for
 * a 7-finding request; both LLM-fix and agent-test carry an existing hard
 * $0.50/request ceiling — see llmCost.ts and api/agent-test/route.ts's
 * COST_CEILING_USD), so worst-case cost per tier stays well under price.
 * Not gospel — revisit once there's real subscriber usage data, same
 * caution PREMIUM_FIX_ALLOWED_OWNERS carried as a placeholder before this.
 *
 * free's agent_test limit is 0 here deliberately — the existing 3-lifetime
 * trial-cookie allowance (trialCookie.ts) is a separate, unauthenticated
 * mechanism layered on top in api/agent-test/route.ts, not tracked through
 * this table at all.
 */
export const TIER_LIMITS: Record<Tier, Record<UsageKind, number>> = {
  free: { llm_fix: 0, agent_test: 0 },
  pro: { llm_fix: 15, agent_test: 15 },
  team: { llm_fix: 50, agent_test: 50 },
};

// Display-only figures — Stripe (via the STRIPE_PRICE_ID_PRO/TEAM env vars)
// is the actual source of truth for what gets charged. Shared between
// account/page.tsx and the landing page's pricing section so the two never
// drift out of copy sync.
export const TIER_DISPLAY_PRICES: Record<"pro" | "team", string> = { pro: "$29/mo", team: "$79/mo" };

export interface Entitlement {
  tier: Tier;
  limits: Record<UsageKind, number>;
  used: Record<UsageKind, number>;
  remaining: Record<UsageKind, number>;
  periodStart: Date;
  periodEnd: Date;
}

/**
 * The single source of truth every paid-feature route checks before doing
 * any LLM-calling work. Reads the account's subscription row (a missing row,
 * or any status other than "active", falls back to free) and counts this
 * billing period's usage_events to compute what's left.
 */
interface SubscriptionRow {
  tier: Tier;
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
}

export async function getEntitlement(accountId: number): Promise<Entitlement> {
  const subRows = (await sql()(
    `SELECT tier, status, current_period_start, current_period_end FROM subscriptions WHERE account_id = $1`,
    [accountId],
  )) as SubscriptionRow[];
  const sub = subRows[0];

  const tier: Tier = sub && sub.status === "active" ? sub.tier : "free";
  // Paying accounts use their real Stripe billing period so the cap resets
  // align with when they're actually charged; free accounts (no Stripe
  // period to reference) fall back to the calendar month.
  const periodStart = sub?.current_period_start ? new Date(sub.current_period_start) : startOfCalendarMonthUtc();
  const periodEnd = sub?.current_period_end ? new Date(sub.current_period_end) : endOfCalendarMonthUtc();

  const limits = TIER_LIMITS[tier];
  const usageRows = (await sql()(
    `SELECT kind, COUNT(*) AS count FROM usage_events WHERE account_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY kind`,
    [accountId, periodStart.toISOString(), periodEnd.toISOString()],
  )) as Array<{ kind: UsageKind; count: string }>;
  const used: Record<UsageKind, number> = { llm_fix: 0, agent_test: 0 };
  for (const row of usageRows) {
    used[row.kind] = Number(row.count);
  }

  return {
    tier,
    limits,
    used,
    remaining: {
      llm_fix: Math.max(0, limits.llm_fix - used.llm_fix),
      agent_test: Math.max(0, limits.agent_test - used.agent_test),
    },
    periodStart,
    periodEnd,
  };
}

/** One row per billable action — called once a paid feature actually runs, never speculatively. */
export async function recordUsage(accountId: number, kind: UsageKind, costUsd: number): Promise<void> {
  await sql()(`INSERT INTO usage_events (account_id, kind, cost_usd) VALUES ($1, $2, $3)`, [accountId, kind, costUsd]);
}

/**
 * The only place subscriptions rows get written — called exclusively from
 * api/billing/webhook/route.ts, never from a client-facing route. Stripe's
 * webhook events are the sole source of truth for entitlement state; the
 * app never trusts a client-reported checkout success.
 */
export async function upsertSubscription(
  accountId: number,
  data: {
    stripeCustomerId: string;
    stripeSubscriptionId: string;
    tier: Tier;
    status: string;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
  },
): Promise<void> {
  await sql()(
    `INSERT INTO subscriptions (account_id, stripe_customer_id, stripe_subscription_id, tier, status, current_period_start, current_period_end, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (account_id) DO UPDATE SET
       stripe_customer_id = excluded.stripe_customer_id,
       stripe_subscription_id = excluded.stripe_subscription_id,
       tier = excluded.tier,
       status = excluded.status,
       current_period_start = excluded.current_period_start,
       current_period_end = excluded.current_period_end,
       updated_at = now()`,
    [
      accountId,
      data.stripeCustomerId,
      data.stripeSubscriptionId,
      data.tier,
      data.status,
      data.currentPeriodStart.toISOString(),
      data.currentPeriodEnd.toISOString(),
    ],
  );
}

/** Marks a subscription canceled without deleting the row — getEntitlement already treats any non-"active" status as free, so cancellation needs no special-case read-side logic. */
export async function markSubscriptionCanceled(stripeSubscriptionId: string): Promise<void> {
  await sql()(`UPDATE subscriptions SET status = 'canceled', updated_at = now() WHERE stripe_subscription_id = $1`, [stripeSubscriptionId]);
}

export async function getStripeCustomerId(accountId: number): Promise<string | undefined> {
  const rows = (await sql()(`SELECT stripe_customer_id FROM subscriptions WHERE account_id = $1`, [accountId])) as Array<{
    stripe_customer_id: string | null;
  }>;
  return rows[0]?.stripe_customer_id ?? undefined;
}

function startOfCalendarMonthUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function endOfCalendarMonthUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}
