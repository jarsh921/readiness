import { describe, expect, it } from "vitest";
import { ReadOnlyStepDecisionSchema, StepDecisionSchema } from "./types.js";

describe("ReadOnlyStepDecisionSchema", () => {
  it("rejects fill", () => {
    expect(ReadOnlyStepDecisionSchema.safeParse({ action: "fill", ref: 1, value: "test@example.com" }).success).toBe(false);
  });

  it("rejects select", () => {
    expect(ReadOnlyStepDecisionSchema.safeParse({ action: "select", ref: 1, value: "option-a" }).success).toBe(false);
  });

  it("accepts click", () => {
    expect(ReadOnlyStepDecisionSchema.safeParse({ action: "click", ref: 1 }).success).toBe(true);
  });

  it("accepts assertVisible", () => {
    expect(ReadOnlyStepDecisionSchema.safeParse({ action: "assertVisible", ref: 1 }).success).toBe(true);
  });

  it("accepts finish", () => {
    expect(ReadOnlyStepDecisionSchema.safeParse({ action: "finish", outcome: "pass", reason: "done" }).success).toBe(true);
  });
});

describe("StepDecisionSchema (regression guard)", () => {
  it("still accepts fill and select — the full schema must stay unrestricted for the local/CLI path", () => {
    expect(StepDecisionSchema.safeParse({ action: "fill", ref: 1, value: "test@example.com" }).success).toBe(true);
    expect(StepDecisionSchema.safeParse({ action: "select", ref: 1, value: "option-a" }).success).toBe(true);
  });
});
