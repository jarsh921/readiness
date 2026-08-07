import type { PlannedFlow, FlowResult, StepLogEntry, StepDecision } from "./types.js";
import type { LlmClient } from "./llmClient.js";
import type { PageDriver } from "./pageState.js";
import type { CostTracker } from "./costTracker.js";
import type { OriginGuardState } from "./originGuard.js";

const MAX_STEPS_PER_FLOW = 15;

// A loading state can legitimately need several identical assertVisible
// re-checks in a row (see pageState/llmClient's patience guidance) — but a
// click/fill/select repeated identically has no such legitimate reason to
// repeat; if the page didn't change last time, doing the exact same thing
// again won't either. Found live: 14 consecutive identical clicks on a
// mailto: link (correctly a no-op — it opens a mail client, not a new page)
// burned an entire flow's step budget instead of trying anything else.
const STUCK_REPEAT_LIMIT = 3;

/** undefined for assertVisible/finish — those never count toward the repeat streak. */
function actionSignature(decision: StepDecision): string | undefined {
  switch (decision.action) {
    case "click":
      return `click:${decision.ref}`;
    case "fill":
      return `fill:${decision.ref}:${decision.value}`;
    case "select":
      return `select:${decision.ref}:${decision.value}`;
    default:
      return undefined;
  }
}

export interface RunFlowOptions {
  flow: PlannedFlow;
  pageDriver: PageDriver;
  llmClient: LlmClient;
  costTracker: CostTracker;
  originGuardState: OriginGuardState;
  maxSteps?: number;
  /** when true, fill/select are structurally unavailable to the model — see ReadOnlyStepDecisionSchema */
  readOnly?: boolean;
}

/**
 * Drives one flow to completion. Every early-exit path other than an
 * explicit model "finish" decision is `inconclusive`, never `failed` — a
 * step cap, a cost ceiling, or a blocked cross-origin navigation is not
 * evidence the app is broken, and scoring it as a failure would be a false
 * positive baked into the product.
 */
export async function runFlow(options: RunFlowOptions): Promise<FlowResult> {
  const { flow, pageDriver, llmClient, costTracker, originGuardState } = options;
  const maxSteps = options.maxSteps ?? MAX_STEPS_PER_FLOW;
  const steps: StepLogEntry[] = [];
  const rollingLog: string[] = [];
  let lastActionSignature: string | undefined;
  let repeatCount = 0;

  for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
    if (!costTracker.hasBudget()) {
      return { flow, outcome: "inconclusive", reason: "cost ceiling reached", steps };
    }
    if (originGuardState.blocked) {
      return { flow, outcome: "inconclusive", reason: blockedReason(originGuardState), steps };
    }

    const pageState = await pageDriver.getState();
    const { decision, usage } = await llmClient.decideStep({
      flow,
      pageState,
      rollingLog,
      stepsRemaining: maxSteps - stepIndex,
      readOnly: options.readOnly,
    });
    costTracker.record(usage);

    if (!decision) {
      return { flow, outcome: "inconclusive", reason: "model did not return a usable step decision", steps };
    }

    if (decision.action === "finish") {
      steps.push({ decision, note: `finished: ${decision.outcome} — ${decision.reason}` });
      return { flow, outcome: decision.outcome, reason: decision.reason, steps };
    }

    const signature = actionSignature(decision);
    if (signature) {
      repeatCount = signature === lastActionSignature ? repeatCount + 1 : 1;
      lastActionSignature = signature;
      if (repeatCount >= STUCK_REPEAT_LIMIT) {
        const reason = `repeated the same action (${signature}) ${repeatCount} times in a row with no progress — likely stuck`;
        steps.push({ decision, note: `stopped: ${reason}` });
        return { flow, outcome: "inconclusive", reason, steps };
      }
    }

    const note = await applyStep(pageDriver, decision);
    steps.push({ decision, note });
    rollingLog.push(note);

    if (originGuardState.blocked) {
      // The step just applied may be exactly what tripped the guard.
      return { flow, outcome: "inconclusive", reason: blockedReason(originGuardState), steps };
    }
  }

  return { flow, outcome: "inconclusive", reason: `hit the ${maxSteps}-step cap without finishing`, steps };
}

function blockedReason(state: OriginGuardState): string {
  return `navigation off the local server's origin was blocked (${state.blockedUrl ?? "unknown url"})`;
}

type ActionStepDecision = Exclude<StepDecision, { action: "finish" }>;

async function applyStep(pageDriver: PageDriver, decision: ActionStepDecision): Promise<string> {
  try {
    switch (decision.action) {
      case "click":
        await pageDriver.click(decision.ref);
        return `clicked [${decision.ref}]`;
      case "fill":
        await pageDriver.fill(decision.ref, decision.value);
        return `filled [${decision.ref}] with "${decision.value}"`;
      case "select":
        await pageDriver.select(decision.ref, decision.value);
        return `selected "${decision.value}" on [${decision.ref}]`;
      case "assertVisible": {
        const visible = await pageDriver.isVisible(decision.ref);
        return visible ? `confirmed [${decision.ref}] is visible` : `[${decision.ref}] was NOT visible`;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `action ${decision.action} on [${decision.ref}] failed: ${message}`;
  }
}
