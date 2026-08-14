export interface LlmFixUsage {
  inputTokens: number;
  outputTokens: number;
}

interface Pricing {
  input: number;
  output: number;
}

// $ per million tokens, keyed by model id — must stay in sync with whatever
// generateLlmFix.ts actually calls (DEFAULT_LLM_FIX_MODEL, or an
// LLM_FIX_MODEL override for local dev). Keyed by model rather than
// hardcoded to one price: found live that a hardcoded Opus-5 rate silently
// mispriced every other model this could be pointed at — a real bug once
// llmFixModel() started resolving to more than one model (e.g. Haiku
// locally). A model missing from this table falls back to the MOST
// expensive known tier deliberately, so an unrecognized model errs toward
// cutting a run off early rather than silently overspending past the ceiling.
const PRICING_PER_MTOK: Record<string, Pricing> = {
  "claude-opus-5": { input: 5, output: 25 },
  "claude-sonnet-5": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};
const FALLBACK_PRICING: Pricing = PRICING_PER_MTOK["claude-opus-5"];

export function llmFixCostOf(usage: LlmFixUsage, model: string): number {
  const pricing = PRICING_PER_MTOK[model] ?? FALLBACK_PRICING;
  return (usage.inputTokens / 1_000_000) * pricing.input + (usage.outputTokens / 1_000_000) * pricing.output;
}

/**
 * One instance per create-fix-pr request — shared across every
 * generateLlmFix call in that request so total spend (not just
 * per-finding spend) is what's actually bounded.
 */
export class LlmFixBudget {
  private spent = 0;

  constructor(
    private readonly ceilingUsd: number,
    private readonly model: string,
  ) {}

  /** Returns just THIS call's own cost (not the running total) — callers attach it to the one fix this call was for, e.g. so usage can be recorded per-fix rather than only in aggregate for the whole PR. */
  record(usage: LlmFixUsage): number {
    const cost = llmFixCostOf(usage, this.model);
    this.spent += cost;
    return cost;
  }

  get totalSpent(): number {
    return this.spent;
  }

  hasBudget(): boolean {
    return this.spent < this.ceilingUsd;
  }

  /** Headroom left in this PR's shared ceiling, before the finding about to start has spent anything of its own. Never negative. */
  remaining(): number {
    return Math.max(0, this.ceilingUsd - this.spent);
  }
}
