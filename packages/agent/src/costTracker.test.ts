import { describe, expect, it } from "vitest";
import { CostTracker, costOf } from "./costTracker.js";

describe("costOf", () => {
  it("prices opus and haiku tokens at their documented per-MTok rates", () => {
    const opusCost = costOf({ model: "claude-opus-5", inputTokens: 1_000_000, outputTokens: 1_000_000 });
    expect(opusCost).toBeCloseTo(5 + 25, 6);

    const haikuCost = costOf({ model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 1_000_000 });
    expect(haikuCost).toBeCloseTo(1 + 5, 6);
  });

  it("scales linearly below a million tokens", () => {
    const cost = costOf({ model: "claude-opus-5", inputTokens: 200_000, outputTokens: 100_000 });
    expect(cost).toBeCloseTo(0.2 * 5 + 0.1 * 25, 6);
  });
});

describe("CostTracker", () => {
  it("accumulates spend across multiple calls", () => {
    const tracker = new CostTracker(10);
    tracker.record({ model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 0 });
    tracker.record({ model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 0 });
    expect(tracker.totalSpent).toBeCloseTo(2, 6);
  });

  it("reports budget available while under the ceiling", () => {
    const tracker = new CostTracker(1);
    tracker.record({ model: "claude-haiku-4-5", inputTokens: 100_000, outputTokens: 0 });
    expect(tracker.hasBudget()).toBe(true);
  });

  it("reports no budget once spend reaches the ceiling", () => {
    const tracker = new CostTracker(1);
    tracker.record({ model: "claude-opus-5", inputTokens: 200_000, outputTokens: 0 }); // $1.00 exactly
    expect(tracker.hasBudget()).toBe(false);
  });
});
