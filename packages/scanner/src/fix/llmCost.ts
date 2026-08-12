export interface LlmFixUsage {
  inputTokens: number;
  outputTokens: number;
}

// $ per million tokens for claude-opus-5 — the only model generateLlmFix.ts
// calls. Deliberately not imported from packages/agent/src/costTracker.ts:
// packages/agent already depends on packages/scanner, so the reverse import
// would be circular. A small duplication instead of a shared-package refactor.
const OPUS_5_PRICING_PER_MTOK = { input: 5, output: 25 };

export function llmFixCostOf(usage: LlmFixUsage): number {
  return (usage.inputTokens / 1_000_000) * OPUS_5_PRICING_PER_MTOK.input + (usage.outputTokens / 1_000_000) * OPUS_5_PRICING_PER_MTOK.output;
}

/**
 * One instance per create-fix-pr request — shared across every
 * generateLlmFix call in that request so total spend (not just
 * per-finding spend) is what's actually bounded.
 */
export class LlmFixBudget {
  private spent = 0;

  constructor(private readonly ceilingUsd: number) {}

  record(usage: LlmFixUsage): number {
    this.spent += llmFixCostOf(usage);
    return this.spent;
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
