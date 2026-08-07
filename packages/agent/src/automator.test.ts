import { describe, expect, it, vi } from "vitest";
import { runFlow } from "./automator.js";
import { CostTracker } from "./costTracker.js";
import type { OriginGuardState } from "./originGuard.js";
import type { LlmClient, DecideStepInput, DecideStepResult } from "./llmClient.js";
import type { PageDriver, PageState } from "./pageState.js";
import type { PlannedFlow, StepDecision } from "./types.js";

const FLOW: PlannedFlow = {
  name: "Sign up",
  description: "A new user creates an account.",
  startingPath: "/signup",
  criticality: "high",
};

const EMPTY_PAGE_STATE: PageState = { url: "http://localhost/signup", title: "Sign up", elements: [], source: "accessibility" };

function stubPageDriver(overrides: Partial<PageDriver> = {}): PageDriver {
  return {
    getState: vi.fn(async () => EMPTY_PAGE_STATE),
    click: vi.fn(async () => {}),
    fill: vi.fn(async () => {}),
    select: vi.fn(async () => {}),
    isVisible: vi.fn(async () => true),
    currentUrl: () => EMPTY_PAGE_STATE.url,
    ...overrides,
  };
}

function llmClientReturning(decisions: (StepDecision | undefined)[]): LlmClient {
  let call = 0;
  return {
    planFlows: vi.fn(),
    decideStep: vi.fn(async (_input: DecideStepInput): Promise<DecideStepResult> => {
      const decision = decisions[Math.min(call, decisions.length - 1)];
      call++;
      return { decision, usage: { model: "claude-haiku-4-5", inputTokens: 100, outputTokens: 20 } };
    }),
  };
}

function freshOriginGuardState(): OriginGuardState {
  return { blocked: false };
}

describe("runFlow", () => {
  it("returns inconclusive, not failed, when the step cap is hit without a finish decision", async () => {
    // Distinct refs each step — never finishes, but also never repeats the
    // same action, so this genuinely exhausts maxSteps rather than tripping
    // the separate repeated-action circuit breaker (covered below).
    const llmClient = llmClientReturning([{ action: "click", ref: 0 }, { action: "click", ref: 1 }, { action: "click", ref: 2 }]);
    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
      maxSteps: 3,
    });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("step cap");
    expect(result.steps).toHaveLength(3);
  });

  it("returns inconclusive once the same click is repeated 3 times in a row, without applying it a 3rd time", async () => {
    const click = vi.fn(async () => {});
    const llmClient = llmClientReturning([{ action: "click", ref: 7 }]); // identical decision every step
    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver({ click }),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
      maxSteps: 10,
    });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("repeated the same action");
    expect(result.reason).toContain("click:7");
    expect(click).toHaveBeenCalledTimes(2); // stopped before actually applying the 3rd repeat
    expect(result.steps).toHaveLength(3);
  });

  it("returns inconclusive after filling the same field with a different value 3 times in a row, never submitting", async () => {
    // Each value is unique, so the exact-match breaker never trips — this
    // is a distinct failure shape: retyping the same field without ever
    // clicking submit in between.
    const fill = vi.fn(async () => {});
    const llmClient = llmClientReturning([
      { action: "fill", ref: 16, value: "https://one.example.com" },
      { action: "fill", ref: 16, value: "https://two.example.com" },
      { action: "fill", ref: 16, value: "https://three.example.com" },
    ]);
    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver({ fill }),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
      maxSteps: 10,
    });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("filled the same field");
    expect(result.reason).toContain("[16]");
    expect(fill).toHaveBeenCalledTimes(2); // stopped before applying the 3rd repeat
    expect(result.steps).toHaveLength(3);
  });

  it("does not trip the fill-same-field breaker when a click resets it in between", async () => {
    const llmClient = llmClientReturning([
      { action: "fill", ref: 16, value: "https://one.example.com" },
      { action: "fill", ref: 16, value: "https://two.example.com" },
      { action: "click", ref: 25 }, // e.g. clicking Scan — resets the streak
      { action: "fill", ref: 16, value: "https://three.example.com" },
      { action: "fill", ref: 16, value: "https://four.example.com" },
      { action: "finish", outcome: "pass", reason: "done" },
    ]);
    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
    });

    expect(result.outcome).toBe("pass");
  });

  it("does not trip the repeat breaker when assertVisible checks are interleaved between distinct clicks", async () => {
    const llmClient = llmClientReturning([
      { action: "click", ref: 1 },
      { action: "assertVisible", ref: 1 },
      { action: "click", ref: 2 },
      { action: "assertVisible", ref: 2 },
      { action: "finish", outcome: "pass", reason: "done" },
    ]);
    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
    });

    expect(result.outcome).toBe("pass");
  });

  it("tolerates a few repeated assertVisible checks in a row (legitimate patient waiting) before breaking", async () => {
    // 4 identical checks — under ASSERT_VISIBLE_REPEAT_LIMIT (5) — followed
    // by a real decision, proving genuine async-wait patience still works.
    const llmClient = llmClientReturning([
      { action: "assertVisible", ref: 3 },
      { action: "assertVisible", ref: 3 },
      { action: "assertVisible", ref: 3 },
      { action: "assertVisible", ref: 3 },
      { action: "finish", outcome: "pass", reason: "eventually confirmed" },
    ]);
    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
    });

    expect(result.outcome).toBe("pass");
    expect(result.steps).toHaveLength(5);
  });

  it("eventually breaks on assertVisible repeated well past the point of being useful", async () => {
    // Found live: a flow re-confirmed the same already-visible element 8
    // times in a row and never transitioned to a decision — patience for a
    // real async wait is legitimate, but it has to end somewhere.
    const llmClient = llmClientReturning([{ action: "assertVisible", ref: 21 }]); // identical every step
    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
      maxSteps: 15,
    });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("repeated the same action");
    expect(result.reason).toContain("assertVisible:21");
    expect(result.steps).toHaveLength(5); // trips at ASSERT_VISIBLE_REPEAT_LIMIT, well short of the 15-step cap
  });

  it("returns inconclusive, not failed, when the origin guard has already blocked a navigation", async () => {
    const state: OriginGuardState = { blocked: true, blockedUrl: "https://evil.example.com/" };
    const llmClient = llmClientReturning([{ action: "click", ref: 0 }]);

    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: state,
    });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("evil.example.com");
    expect(llmClient.decideStep).not.toHaveBeenCalled();
  });

  it("returns inconclusive when a step applied mid-flow trips the origin guard", async () => {
    const state = freshOriginGuardState();
    const pageDriver = stubPageDriver({
      click: vi.fn(async () => {
        state.blocked = true;
        state.blockedUrl = "https://oauth.example.com/authorize";
      }),
    });
    const llmClient = llmClientReturning([{ action: "click", ref: 0 }]);

    const result = await runFlow({ flow: FLOW, pageDriver, llmClient, costTracker: new CostTracker(100), originGuardState: state });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("oauth.example.com");
    expect(result.steps).toHaveLength(1);
  });

  it("returns inconclusive immediately once the cost ceiling is already exhausted", async () => {
    const costTracker = new CostTracker(0); // zero budget — hasBudget() is false from the start
    const llmClient = llmClientReturning([{ action: "click", ref: 0 }]);

    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker,
      originGuardState: freshOriginGuardState(),
    });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("cost ceiling");
    expect(llmClient.decideStep).not.toHaveBeenCalled();
  });

  it("passes through a model's finish(pass) decision as the flow outcome", async () => {
    const llmClient = llmClientReturning([{ action: "finish", outcome: "pass", reason: "account created" }]);

    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
    });

    expect(result.outcome).toBe("pass");
    expect(result.reason).toBe("account created");
  });

  it("passes through a model's finish(fail) decision as the flow outcome", async () => {
    const llmClient = llmClientReturning([{ action: "finish", outcome: "fail", reason: "submit button did nothing" }]);

    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
    });

    expect(result.outcome).toBe("fail");
    expect(result.reason).toBe("submit button did nothing");
  });

  it("returns inconclusive when the model returns no usable decision", async () => {
    const llmClient = llmClientReturning([undefined]);

    const result = await runFlow({
      flow: FLOW,
      pageDriver: stubPageDriver(),
      llmClient,
      costTracker: new CostTracker(100),
      originGuardState: freshOriginGuardState(),
    });

    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toContain("did not return a usable step decision");
  });
});
