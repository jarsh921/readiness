import { DEFAULT_LLM_FIX_MODEL } from "@readiness/scanner";
import { TIER_MONTHLY_DOLLAR_BUDGET, type Tier } from "./entitlements";

// Hard safety rail on any SINGLE PR's (or single reply-retry's) LLM-fix
// spend, regardless of how much of the tier's monthly dollar budget is
// still unused — bounds worst-case risk from one pathological request (a
// huge repo, an unusually expensive run of locator-less exploration) even
// on a maximally-fresh billing period. llmFixCeilingUsd (below) is what
// every LlmFixBudget actually gets constructed with; this is only its
// upper bound.
export const LLM_FIX_HARD_CEILING_USD = 2;

/**
 * The actual per-PR (or per-retry) LLM-fix spend ceiling — shared between
 * api/github/create-fix-pr/route.ts (the manual flow), api/github/webhook/route.ts's
 * automatic push-triggered flow, and its reply-triggered retry, so a
 * policy change only has to happen once.
 *
 * Scales with how much of the account's MONTHLY dollar allowance
 * (TIER_MONTHLY_DOLLAR_BUDGET, entitlements.ts) is left, not a flat
 * number: a fresh-quota PR — e.g. a first scan, with the most findings and
 * nothing spent yet this billing period — gets to spend up to the hard
 * ceiling; a PR later in the month, after other fixes already spent part
 * of the monthly allowance, gets a smaller one. This is what actually lets
 * the highest-value scan (the first one) get more fixed, instead of every
 * PR being truncated at the same flat amount regardless of how much room
 * is actually left. In practice the llm_fix COUNT limit (entitlements.ts's
 * TIER_LIMITS) is expected to bind before this dollar figure ever does —
 * see TIER_MONTHLY_DOLLAR_BUDGET's own comment for why.
 */
export function llmFixCeilingUsd(spentUsd: number, tier: Tier): number {
  const remainingMonthly = Math.max(0, TIER_MONTHLY_DOLLAR_BUDGET[tier] - spentUsd);
  return Math.min(LLM_FIX_HARD_CEILING_USD, remainingMonthly);
}

// Still real ANTHROPIC_API_KEY billing, never subscription auth — just a
// cheaper model outside production so iterating on the LLM-fix path locally
// (`next dev`) doesn't repeatedly spend Opus-tier tokens on the same
// handful of test findings. LLM_FIX_MODEL is an explicit escape hatch (e.g.
// to force Opus locally for a realistic test); absent that, Next.js sets
// NODE_ENV=production for any real build — including Vercel Preview — so
// this only ever selects the cheap model under `next dev`.
export function llmFixModel(): string {
  return process.env.LLM_FIX_MODEL ?? (process.env.NODE_ENV === "production" ? DEFAULT_LLM_FIX_MODEL : "claude-haiku-4-5");
}
