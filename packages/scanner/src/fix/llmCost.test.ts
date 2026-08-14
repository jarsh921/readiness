import { describe, expect, it } from "vitest";
import { LlmFixBudget, llmFixCostOf } from "./llmCost.js";

describe("llmFixCostOf", () => {
  it("prices opus-5 tokens at the documented per-MTok rate", () => {
    const cost = llmFixCostOf({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, "claude-opus-5");
    expect(cost).toBeCloseTo(5 + 25, 6);
  });

  it("prices sonnet-5 tokens at its own, cheaper per-MTok rate", () => {
    const cost = llmFixCostOf({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, "claude-sonnet-5");
    expect(cost).toBeCloseTo(3 + 15, 6);
  });

  it("prices haiku-4-5 tokens at its own rate", () => {
    const cost = llmFixCostOf({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, "claude-haiku-4-5");
    expect(cost).toBeCloseTo(1 + 5, 6);
  });

  it("falls back to the most expensive known tier for an unrecognized model, rather than under-pricing it", () => {
    const cost = llmFixCostOf({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, "some-future-model");
    expect(cost).toBeCloseTo(5 + 25, 6); // same as opus-5 — the fallback tier
  });

  it("scales linearly below a million tokens", () => {
    const cost = llmFixCostOf({ inputTokens: 200_000, outputTokens: 100_000 }, "claude-sonnet-5");
    expect(cost).toBeCloseTo(0.2 * 3 + 0.1 * 15, 6);
  });
});

describe("LlmFixBudget", () => {
  it("accumulates spend across multiple calls, priced at the model it was constructed with", () => {
    const budget = new LlmFixBudget(10, "claude-opus-5");
    budget.record({ inputTokens: 1_000_000, outputTokens: 0 });
    budget.record({ inputTokens: 1_000_000, outputTokens: 0 });
    expect(budget.totalSpent).toBeCloseTo(10, 6);
  });

  it("record() returns just that call's own cost, not the running total — callers attach it to one specific fix", () => {
    const budget = new LlmFixBudget(10, "claude-opus-5");
    const first = budget.record({ inputTokens: 1_000_000, outputTokens: 0 }); // $5
    const second = budget.record({ inputTokens: 200_000, outputTokens: 0 }); // $1
    expect(first).toBeCloseTo(5, 6);
    expect(second).toBeCloseTo(1, 6);
    expect(budget.totalSpent).toBeCloseTo(6, 6);
  });

  it("prices a sonnet-5 budget more cheaply than the same usage would cost on opus-5", () => {
    const opusBudget = new LlmFixBudget(100, "claude-opus-5");
    opusBudget.record({ inputTokens: 1_000_000, outputTokens: 0 });

    const sonnetBudget = new LlmFixBudget(100, "claude-sonnet-5");
    sonnetBudget.record({ inputTokens: 1_000_000, outputTokens: 0 });

    expect(sonnetBudget.totalSpent).toBeLessThan(opusBudget.totalSpent);
  });

  it("reports budget available while under the ceiling", () => {
    const budget = new LlmFixBudget(1, "claude-opus-5");
    budget.record({ inputTokens: 100_000, outputTokens: 0 });
    expect(budget.hasBudget()).toBe(true);
  });

  it("reports no budget once spend reaches the ceiling", () => {
    const budget = new LlmFixBudget(1, "claude-opus-5");
    budget.record({ inputTokens: 200_000, outputTokens: 0 }); // $1.00 exactly at opus-5 rates
    expect(budget.hasBudget()).toBe(false);
  });

  it("remaining() reflects the ceiling minus spend so far", () => {
    const budget = new LlmFixBudget(1, "claude-opus-5");
    budget.record({ inputTokens: 100_000, outputTokens: 0 }); // $0.50
    expect(budget.remaining()).toBeCloseTo(0.5, 6);
  });

  it("remaining() never goes negative even if spend overshoots the ceiling", () => {
    const budget = new LlmFixBudget(1, "claude-opus-5");
    budget.record({ inputTokens: 1_000_000, outputTokens: 0 }); // $5.00, well over
    expect(budget.remaining()).toBe(0);
  });
});
