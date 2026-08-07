import Anthropic, { APIError, AnthropicError } from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { PlannedFlowsSchema, StepDecisionSchema, ReadOnlyStepDecisionSchema, type PlannedFlow, type StepDecision } from "./types.js";
import type { ModelUsage } from "./costTracker.js";
import type { PageState, PageElement } from "./pageState.js";

export interface PlanFlowsInput {
  repoSummary: string;
  /** steers the planner away from flows that need a form submission it won't be able to perform */
  readOnly?: boolean;
}

export interface PlanFlowsResult {
  flows: PlannedFlow[];
  usage: ModelUsage;
  /** true when the planner call itself was declined by safety classifiers — not an error, just "no flows this run" */
  refused: boolean;
}

export interface DecideStepInput {
  flow: PlannedFlow;
  pageState: PageState;
  /** elements present now that weren't present in the previous check — see pageStateDiff.ts. Empty on the first step of a flow (nothing to compare against yet). */
  newSinceLastCheck: PageElement[];
  /** prior steps in this flow, one short note per step — not the full conversation */
  rollingLog: string[];
  stepsRemaining: number;
  /** when true, fill/select are structurally unavailable — see ReadOnlyStepDecisionSchema */
  readOnly?: boolean;
}

export interface DecideStepResult {
  /** undefined when the model refused or returned something unparseable — the harness treats this as inconclusive, not a failure */
  decision: StepDecision | undefined;
  usage: ModelUsage;
}

/**
 * Injectable seam: everything in planner.ts/automator.ts that isn't the LLM
 * call itself (prompt construction, harness control flow, Finding
 * conversion) is testable against a mock of this interface with no API key.
 */
export interface LlmClient {
  planFlows(input: PlanFlowsInput): Promise<PlanFlowsResult>;
  decideStep(input: DecideStepInput): Promise<DecideStepResult>;
}

export class AnthropicLlmClient implements LlmClient {
  private readonly client: Anthropic;

  constructor() {
    // Bare constructor — resolves ANTHROPIC_API_KEY (or an `ant auth login`
    // profile) from the environment. The CLI layer checks the key is present
    // before ever constructing this client.
    this.client = new Anthropic();
  }

  async planFlows(input: PlanFlowsInput): Promise<PlanFlowsResult> {
    const response = await this.client.messages.parse({
      model: "claude-opus-5",
      max_tokens: 4096,
      output_config: { format: zodOutputFormat(PlannedFlowsSchema) },
      messages: [{ role: "user", content: buildPlannerPrompt(input.repoSummary, input.readOnly) }],
    });

    const usage: ModelUsage = {
      model: "claude-opus-5",
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };

    if (response.stop_reason === "refusal") {
      return { flows: [], usage, refused: true };
    }
    if (!response.parsed_output) {
      return { flows: [], usage, refused: false };
    }

    return { flows: response.parsed_output.flows.slice(0, 5), usage, refused: false };
  }

  async decideStep(input: DecideStepInput): Promise<DecideStepResult> {
    const fallbackUsage: ModelUsage = { model: "claude-haiku-4-5", inputTokens: 0, outputTokens: 0 };

    // Two explicit branches rather than a shared variable holding either
    // schema's zodOutputFormat() — keeps parsed_output's inferred type tied
    // directly to the schema actually used in that branch, rather than
    // collapsing to a union TypeScript can't narrow from a runtime check.
    if (input.readOnly) {
      let response;
      try {
        response = await this.client.messages.parse({
          model: "claude-haiku-4-5",
          max_tokens: 1024,
          output_config: { format: zodOutputFormat(ReadOnlyStepDecisionSchema) },
          messages: [{ role: "user", content: buildStepPrompt(input) }],
        });
      } catch (err) {
        if (isStructuredOutputParseError(err)) return { decision: undefined, usage: fallbackUsage };
        throw err;
      }

      const usage: ModelUsage = {
        model: "claude-haiku-4-5",
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      };

      if (response.stop_reason === "refusal" || !response.parsed_output) {
        return { decision: undefined, usage };
      }

      return { decision: response.parsed_output, usage };
    }

    let response;
    try {
      response = await this.client.messages.parse({
        model: "claude-haiku-4-5",
        max_tokens: 1024,
        output_config: { format: zodOutputFormat(StepDecisionSchema) },
        messages: [{ role: "user", content: buildStepPrompt(input) }],
      });
    } catch (err) {
      if (isStructuredOutputParseError(err)) return { decision: undefined, usage: fallbackUsage };
      throw err;
    }

    const usage: ModelUsage = {
      model: "claude-haiku-4-5",
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };

    if (response.stop_reason === "refusal" || !response.parsed_output) {
      return { decision: undefined, usage };
    }

    return { decision: response.parsed_output, usage };
  }
}

// The API's structured-output enforcement usually keeps the model within
// the schema, but not always — seen live: a flow whose own description said
// "scrolls to the footer" led the model to emit an action outside the
// click/fill/select/assertVisible/finish set (there's no scroll action; a
// click auto-scrolls its target into view), and messages.parse() throws a
// bare AnthropicError post-response rather than returning it as data. A real
// API failure (auth, rate limit, connection) is an APIError subclass and
// should still propagate — only the schema-validation failure is treated as
// "the model didn't return a usable step" and folded into the same graceful
// inconclusive path as a refusal.
export function isStructuredOutputParseError(err: unknown): boolean {
  return err instanceof AnthropicError && !(err instanceof APIError);
}

function buildPlannerPrompt(repoSummary: string, readOnly?: boolean): string {
  return [
    "You are planning a small number of realistic user flows to functionally test a web app, based on the repo structure below.",
    "Pick at most 5 flows that a real user would actually take, favoring the most important/central ones over edge cases.",
    "Ground every flow in what the file/route list below actually shows. Do not invent a flow for a page that doesn't appear there just because it's common on other websites — e.g. don't plan an \"About page\" or \"Contact form\" flow unless there's a real about/contact route in the list. If the app looks like a single page with a few features rather than a multi-page site, plan flows around its real features and in-page interactions instead of assuming separate top-level pages exist. This applies just as much to in-page structure as to separate pages — don't plan a flow like \"in-page section navigation\" assuming a multi-section anchor nav (Features/Pricing/About-style) exists unless the file list gives real evidence of it; a single anchor link that just scrolls to one form isn't that.",
    "Every flow must be achievable using only click, fill, select, and assertVisible on a single fixed-size desktop browser — there is no way to resize the viewport, no drag-and-drop, no keyboard shortcuts, and no way to pick a real file from disk. Don't plan a flow like \"mobile viewport rendering\", \"resize the window\", or anything that depends on one of those — it's not something this test run can actually do, and it'll just get stuck with nothing productive to check.",
    "For each flow, give a short name, a one-sentence description of what the user does, the path to start the flow at, and how critical that flow is to the app working at all (low/medium/high).",
    readOnly
      ? "This test run is READ-ONLY: it can navigate and click, but cannot fill out or submit any form. Favor flows achievable through browsing and clicking alone (viewing pages, following navigation, opening menus) — avoid flows whose goal requires completing a signup, checkout, contact, or other form-submission step, since those cannot be verified this run."
      : undefined,
    "",
    repoSummary,
  ].filter((line): line is string => line !== undefined).join("\n");
}

function buildStepPrompt(input: DecideStepInput): string {
  const elementsList = input.pageState.elements.map((e) => `  [${e.ref}] ${e.role} "${e.name}"`).join("\n");
  const log = input.rollingLog.length > 0 ? input.rollingLog.join("\n") : "(no steps taken yet)";

  // input.rollingLog.length === 0 doubles as "is this the first check of the
  // flow" — the diff has nothing to compare against yet at that point,
  // which reads differently from a real "nothing changed" result.
  const newElementsText =
    input.rollingLog.length === 0
      ? "(this is your first check this flow — nothing to compare against yet)"
      : input.newSinceLastCheck.length > 0
        ? input.newSinceLastCheck.map((e) => `  [${e.ref}] ${e.role} "${e.name}"`).join("\n")
        : "(nothing — the page looks the same as after your last action)";

  return [
    `You are testing this user flow: "${input.flow.name}" — ${input.flow.description}`,
    `You have ${input.stepsRemaining} step(s) left before this flow times out.`,
    input.readOnly
      ? "This test run is READ-ONLY: you cannot fill out or submit forms, only click and assert visibility. If this flow's stated goal genuinely requires submitting a form, judge only what's visibly verifiable instead (the right fields/controls are present, the page renders with no errors) and finish \"pass\" on that basis — do not finish \"fail\" just because the read-only restriction stopped you from completing a step that needed a form submission."
      : undefined,
    "",
    "Steps so far:",
    log,
    "",
    `Current page: ${input.pageState.title} (${input.pageState.url})`,
    "Interactive elements:",
    elementsList || "  (none found)",
    "",
    "New since your last check (elements that weren't there before — your best signal for what actually changed as a result of your last action, on any site, since it's based on what's genuinely new rather than guessing which text looks like a real result vs. static content):",
    newElementsText,
    "",
    `Decide the next single action. The only available actions are: click, ${input.readOnly ? "" : "fill, select, "}assertVisible, and finish — there is no scroll action, and none is needed: clicking a [ref] automatically scrolls it into view first.`,
    'A loading/in-progress state — a disabled button reading "Scanning…"/"Loading…", a spinner, or a page that looks unchanged right after your last action — is not evidence of failure by itself; a real operation like a live scan can legitimately take tens of seconds. If steps remain, use assertVisible to check again rather than concluding the flow failed — but once a check confirms the thing you were actually waiting for, act on that; don\'t keep re-checking the same already-confirmed fact.',
    "When waiting for an operation you triggered to finish, re-checking the control you clicked (e.g. the button itself) tells you nothing — a button is typically visible whether it's idle, loading, or done, so its visibility never changes and repeating that check can't show progress. Wait for a *different* element that only appears or changes once the operation completes (a result, a status indicator, a new value) — check the \"New since your last check\" list above for exactly that, rather than guessing.",
    'An element whose name starts with "Example — " is static illustrative content the page always shows, not a real result — it exists on the page before you do anything and never changes. Never use it as evidence that your own action (e.g. a scan you just ran) succeeded; look for a different element without that prefix instead.',
    'Landing on a third-party site (e.g. a GitHub/Google login or authorization page) right after clicking something whose own label says it connects or signs in to that service is the correct, intended outcome, not a failure — only treat it as broken if the flow\'s own goal specifically required staying on this app\'s own pages.',
    'A submit control that stays disabled while a required field is empty is a valid, common way of handling invalid input — it prevents the bad submission from ever happening, which is not the same as a silent failure. That counts as working validation, not brokenness. If you\'re specifically testing how invalid input is handled, prefer entering real-but-invalid input (e.g. a malformed value) over submitting a blank form, and accept either an inline error message or the control staying correctly disabled as a pass.',
    'Use "finish" with outcome "pass" once the flow\'s goal is clearly achieved, or "fail" only for a definitive broken state (an error message, a crash, a dead end, a control that doesn\'t do what it claims) — not for an operation that\'s still visibly in progress. Refer to elements only by their [ref] number.',
    "Your finish reason must only state things you actually checked in this flow — an assertVisible you ran, or a value you can see in the current elements list above. Don't cite a specific number, message, or outcome (e.g. a score, a count, \"it changed from X to Y\") unless a step in the log above actually confirms it; if you didn't check, describe what you did check instead of guessing what probably happened.",
    "A fact you checked before your last click/fill/select doesn't automatically still hold — re-check it if you're going to cite it, since that action may have changed it (e.g. filling a valid value into a field can enable a button that was disabled before). And if the flow's goal describes more than one distinct action (e.g. \"do X, then change the input and do X again\"), your own step log above must show you actually took each one — don't finish \"pass\" describing a second attempt, a repeat, or a comparison you never actually performed as a step.",
  ].filter((line): line is string => line !== undefined).join("\n");
}
