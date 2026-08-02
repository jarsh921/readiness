import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { PlannedFlowsSchema, StepDecisionSchema, type PlannedFlow, type StepDecision } from "./types.js";
import type { ModelUsage } from "./costTracker.js";
import type { PageState } from "./pageState.js";

export interface PlanFlowsInput {
  repoSummary: string;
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
  /** prior steps in this flow, one short note per step — not the full conversation */
  rollingLog: string[];
  stepsRemaining: number;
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
      messages: [{ role: "user", content: buildPlannerPrompt(input.repoSummary) }],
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
    const response = await this.client.messages.parse({
      model: "claude-haiku-4-5",
      max_tokens: 1024,
      output_config: { format: zodOutputFormat(StepDecisionSchema) },
      messages: [{ role: "user", content: buildStepPrompt(input) }],
    });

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

function buildPlannerPrompt(repoSummary: string): string {
  return [
    "You are planning a small number of realistic user flows to functionally test a web app, based on the repo structure below.",
    "Pick at most 5 flows that a real user would actually take, favoring the most important/central ones over edge cases.",
    "For each flow, give a short name, a one-sentence description of what the user does, the path to start the flow at, and how critical that flow is to the app working at all (low/medium/high).",
    "",
    repoSummary,
  ].join("\n");
}

function buildStepPrompt(input: DecideStepInput): string {
  const elementsList = input.pageState.elements.map((e) => `  [${e.ref}] ${e.role} "${e.name}"`).join("\n");
  const log = input.rollingLog.length > 0 ? input.rollingLog.join("\n") : "(no steps taken yet)";

  return [
    `You are testing this user flow: "${input.flow.name}" — ${input.flow.description}`,
    `You have ${input.stepsRemaining} step(s) left before this flow times out.`,
    "",
    "Steps so far:",
    log,
    "",
    `Current page: ${input.pageState.title} (${input.pageState.url})`,
    "Interactive elements:",
    elementsList || "  (none found)",
    "",
    'Decide the next single action. Use "finish" with outcome "pass" once the flow\'s goal is clearly achieved, or "fail" if the app is clearly broken (an error message, a dead end, a control that doesn\'t do what it claims). Refer to elements only by their [ref] number.',
  ].join("\n");
}
