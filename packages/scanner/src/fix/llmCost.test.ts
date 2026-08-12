import { describe, expect, it } from "vitest";
import { LlmFixBudget, llmFixCostOf } from "./llmCost.js";

describe("llmFixCostOf", () => {
  it("prices opus-5 tokens at the documented per-MTok rate", () => {
    const cost = llmFixCostOf({ inputTokens: 1_000_000, outputTokens: 1_000_000 });
    expect(cost).toBeCloseTo(5 + 25, 6);
  });

  it("scales linearly below a million tokens", () => {
    const cost = llmFixCostOf({ inputTokens: 200_000, outputTokens: 100_000 });
    expect(cost).toBeCloseTo(0.2 * 5 + 0.1 * 25, 6);
  });
});

describe("LlmFixBudget", () => {
  it("accumulates spend across multiple calls", () => {
    const budget = new LlmFixBudget(10);
    budget.record({ inputTokens: 1_000_000, outputTokens: 0 });
    budget.record({ inputTokens: 1_000_000, outputTokens: 0 });
    expect(budget.totalSpent).toBeCloseTo(10, 6);
  });

  it("reports budget available while under the ceiling", () => {
    const budget = new LlmFixBudget(1);
    budget.record({ inputTokens: 100_000, outputTokens: 0 });
    expect(budget.hasBudget()).toBe(true);
  });

  it("reports no budget once spend reaches the ceiling", () => {
    const budget = new LlmFixBudget(1);
    budget.record({ inputTokens: 200_000, outputTokens: 0 }); // $1.00 exactly
    expect(budget.hasBudget()).toBe(false);
  });

  it("remaining() reflects the ceiling minus spend so far", () => {
    const budget = new LlmFixBudget(1);
    budget.record({ inputTokens: 100_000, outputTokens: 0 }); // $0.50
    expect(budget.remaining()).toBeCloseTo(0.5, 6);
  });

  it("remaining() never goes negative even if spend overshoots the ceiling", () => {
    const budget = new LlmFixBudget(1);
    budget.record({ inputTokens: 1_000_000, outputTokens: 0 }); // $5.00, well over
    expect(budget.remaining()).toBe(0);
  });
});
