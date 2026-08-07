import type { PlannedFlow, FlowResult, StepLogEntry, StepDecision } from "./types.js";
import type { LlmClient } from "./llmClient.js";
import type { PageDriver, PageState } from "./pageState.js";
import type { CostTracker } from "./costTracker.js";
import type { OriginGuardState } from "./originGuard.js";
import { diffNewElements } from "./pageStateDiff.js";

const MAX_STEPS_PER_FLOW = 15;

// A click/fill/select repeated identically has no legitimate reason to
// repeat at all — if the page didn't change last time, doing the exact same
// thing again won't either. Found live: 14 consecutive identical clicks on
// a mailto: link (correctly a no-op — it opens a mail client, not a new
// page) burned an entire flow's step budget instead of trying anything else.
const STUCK_REPEAT_LIMIT = 3;

// assertVisible gets more slack than that — repeating it IS the sanctioned
// way to wait out a real async operation (see pageState/llmClient's
// patience guidance) — but even that patience has to end somewhere. Found
// live: a flow re-confirmed the same already-visible element 8 times in a
// row (after 5 more on a different ref) and still never transitioned to a
// finish decision, burning the entire step budget on a fact it had already
// established rather than acting on it.
const ASSERT_VISIBLE_REPEAT_LIMIT = 5;

// A different failure shape from the exact-repeat case above: filling the
// SAME field with a DIFFERENT value each time never trips the exact-match
// breaker (every signature is unique), but never once clicking submit
// in between is just as unproductive. Found live: a flow filled the URL
// field with 7 different made-up URLs in a row, never once re-clicking
// Scan, and burned the rest of its step budget doing it.
const FILL_SAME_FIELD_LIMIT = 3;

interface RepeatSignature {
  signature: string;
  limit: number;
}

/** undefined for finish — that's handled separately and never counts toward the repeat streak. */
function actionSignature(decision: StepDecision): RepeatSignature | undefined {
  switch (decision.action) {
    case "click":
      return { signature: `click:${decision.ref}`, limit: STUCK_REPEAT_LIMIT };
    case "fill":
      return { signature: `fill:${decision.ref}:${decision.value}`, limit: STUCK_REPEAT_LIMIT };
    case "select":
      return { signature: `select:${decision.ref}:${decision.value}`, limit: STUCK_REPEAT_LIMIT };
    case "assertVisible":
      return { signature: `assertVisible:${decision.ref}`, limit: ASSERT_VISIBLE_REPEAT_LIMIT };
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
  let lastFillRef: number | undefined;
  let fillRepeatCount = 0;
  let previousPageState: PageState | undefined;

  for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
    if (!costTracker.hasBudget()) {
      return { flow, outcome: "inconclusive", reason: "cost ceiling reached", steps };
    }
    if (originGuardState.blocked) {
      return { flow, outcome: "inconclusive", reason: blockedReason(originGuardState), steps };
    }

    const pageState = await pageDriver.getState();
    // The model's only general-purpose way to tell "this appeared because
    // of what I just did" from "this was already here" — matters on any
    // site, not just ours, since it's based on what actually changed rather
    // than guessing which text looks like static/illustrative content.
    const newSinceLastCheck = diffNewElements(previousPageState?.elements, pageState.elements);
    previousPageState = pageState;

    const { decision, usage } = await llmClient.decideStep({
      flow,
      pageState,
      newSinceLastCheck,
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

    const repeat = actionSignature(decision);
    if (repeat) {
      repeatCount = repeat.signature === lastActionSignature ? repeatCount + 1 : 1;
      lastActionSignature = repeat.signature;
      if (repeatCount >= repeat.limit) {
        const reason = `repeated the same action (${repeat.signature}) ${repeatCount} times in a row with no progress — likely stuck`;
        steps.push({ decision, note: `stopped: ${reason}` });
        return { flow, outcome: "inconclusive", reason, steps };
      }
    }

    if (decision.action === "fill") {
      fillRepeatCount = decision.ref === lastFillRef ? fillRepeatCount + 1 : 1;
      lastFillRef = decision.ref;
      if (fillRepeatCount >= FILL_SAME_FIELD_LIMIT) {
        const reason = `filled the same field ([${decision.ref}]) ${fillRepeatCount} times in a row with a different value each time, never submitting — likely stuck`;
        steps.push({ decision, note: `stopped: ${reason}` });
        return { flow, outcome: "inconclusive", reason, steps };
      }
    } else {
      lastFillRef = undefined;
      fillRepeatCount = 0;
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
