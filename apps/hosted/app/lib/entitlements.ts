import { sql } from "./db";

export type Tier = "free" | "pro" | "team";
export type UsageKind = "llm_fix" | "agent_test";

/**
 * llm_fix counts individual AI-generated fixes actually applied this
 * period — one usage_events row per fix (see computeFixPR.ts's and
 * webhook.ts's recordUsage calls) — not PRs opened. A single PR can carry
 * anywhere from 1 fix up to MAX_LLM_FINDINGS_PER_PR (8) plus a few more
 * from the test-writing paths, so counting PRs badly underrepresented how
 * much a "big" PR actually cost relative to a "small" one; this tracks the
 * real cost driver directly instead.
 *
 * First-pass numbers: pro/team scaled up from the old PR-based limits
 * (15/50) by a rough ~4-average-fixes-per-PR factor, cross-checked against
 * TIER_MONTHLY_DOLLAR_BUDGET below so worst-case $ spend still stays well
 * under price even if every fix costs on the expensive end. Not gospel —
 * revisit once there's real subscriber usage data, same caution
 * PREMIUM_FIX_ALLOWED_OWNERS carried as a placeholder before this.
 *
 * free's agent_test limit is 0 here deliberately — the existing 3-lifetime
 * trial-cookie allowance (trialCookie.ts) is a separate, unauthenticated
 * mechanism layered on top in api/agent-test/route.ts, not tracked through
 * this table at all.
 */
export const TIER_LIMITS: Record<Tier, Record<UsageKind, number>> = {
  free: { llm_fix: 0, agent_test: 0 },
  pro: { llm_fix: 60, agent_test: 15 },
  team: { llm_fix: 200, agent_test: 50 },
};

/**
 * Real $ ceiling on llm_fix spend per billing period — independent of the
 * llm_fix COUNT above, since a fix's actual cost varies (a dependency-CVE
 * bump is cheap; a locator-less fix that explores via several read_file
 * rounds, or the coverage-test-writer's real npm install + test run, cost
 * more). Used to scale the per-PR spend ceiling (llmFixConfig.ts's
 * llmFixCeilingUsd) so a fresh-quota PR (e.g. a first scan, with the most
 * findings and the least of the month's allowance spent) can spend more
 * than a later one, instead of every PR being capped at the same flat
 * amount regardless of how much room is actually left. Sized so the
 * llm_fix COUNT limit above would almost always bind first in practice
 * (real observed cost: a few cents per average fix) — this is the
 * worst-case dollar backstop, not the expected spend.
 */
export const TIER_MONTHLY_DOLLAR_BUDGET: Record<Tier, number> = {
  free: 0,
  pro: 9,
  team: 30,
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
  /** Actual $ spent this period (SUM of usage_events.cost_usd, not a count) — used to scale the per-PR LLM-fix ceiling (llmFixConfig.ts's llmFixCeilingUsd), never shown to users directly. */
  spentUsd: Record<UsageKind, number>;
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
    `SELECT kind, COUNT(*) AS count, SUM(cost_usd) AS total_cost FROM usage_events WHERE account_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY kind`,
    [accountId, periodStart.toISOString(), periodEnd.toISOString()],
  )) as Array<{ kind: UsageKind; count: string; total_cost: string | null }>;
  const used: Record<UsageKind, number> = { llm_fix: 0, agent_test: 0 };
  const spentUsd: Record<UsageKind, number> = { llm_fix: 0, agent_test: 0 };
  for (const row of usageRows) {
    used[row.kind] = Number(row.count);
    spentUsd[row.kind] = Number(row.total_cost ?? 0);
  }

  return {
    tier,
    limits,
    used,
    remaining: {
      llm_fix: Math.max(0, limits.llm_fix - used.llm_fix),
      agent_test: Math.max(0, limits.agent_test - used.agent_test),
    },
    spentUsd,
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
