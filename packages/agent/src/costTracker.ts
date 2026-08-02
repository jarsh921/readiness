export type AgentModel = "claude-opus-5" | "claude-haiku-4-5";

export interface ModelUsage {
  model: AgentModel;
  inputTokens: number;
  outputTokens: number;
}

// $ per million tokens — verified against the current Claude API pricing table.
const PRICING_PER_MTOK: Record<AgentModel, { input: number; output: number }> = {
  "claude-opus-5": { input: 5, output: 25 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

export function costOf(usage: ModelUsage): number {
  const rate = PRICING_PER_MTOK[usage.model];
  return (usage.inputTokens / 1_000_000) * rate.input + (usage.outputTokens / 1_000_000) * rate.output;
}

/**
 * The authoritative stop condition for an agent pass. Flow/step/wall-clock
 * caps are secondary limits — this dollar ceiling is what actually bounds
 * spend, since a run with many cheap steps could otherwise blow past a
 * count-based cap's intent while staying "within limits" on paper.
 */
export class CostTracker {
  private spent = 0;

  constructor(private readonly ceilingUsd: number) {}

  record(usage: ModelUsage): number {
    this.spent += costOf(usage);
    return this.spent;
  }

  get totalSpent(): number {
    return this.spent;
  }

  hasBudget(): boolean {
    return this.spent < this.ceilingUsd;
  }
}
