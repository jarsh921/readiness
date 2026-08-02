// The Anthropic SDK's zodOutputFormat() targets the Zod v4 API. zod 3.25+
// ships that API at the "zod/v4" subpath without requiring a major-version
// bump of the zod dependency itself — import from there, not "zod".
import { z } from "zod/v4";

export const PlannedFlowSchema = z.object({
  name: z.string(),
  description: z.string(),
  startingPath: z.string(),
  criticality: z.enum(["low", "medium", "high"]),
});
export type PlannedFlow = z.infer<typeof PlannedFlowSchema>;

export const PlannedFlowsSchema = z.object({
  flows: z.array(PlannedFlowSchema),
});
export type PlannedFlows = z.infer<typeof PlannedFlowsSchema>;

const ClickStepSchema = z.object({ action: z.literal("click"), ref: z.number().int() });
const FillStepSchema = z.object({ action: z.literal("fill"), ref: z.number().int(), value: z.string() });
const SelectStepSchema = z.object({ action: z.literal("select"), ref: z.number().int(), value: z.string() });
const AssertVisibleStepSchema = z.object({ action: z.literal("assertVisible"), ref: z.number().int() });
const FinishStepSchema = z.object({
  action: z.literal("finish"),
  outcome: z.enum(["pass", "fail"]),
  reason: z.string(),
});

export const StepDecisionSchema = z.discriminatedUnion("action", [
  ClickStepSchema,
  FillStepSchema,
  SelectStepSchema,
  AssertVisibleStepSchema,
  FinishStepSchema,
]);
export type StepDecision = z.infer<typeof StepDecisionSchema>;

export type FlowOutcome = "pass" | "fail" | "inconclusive";

export interface StepLogEntry {
  decision: StepDecision;
  /** one-line summary of what happened, fed back into the rolling log for the next step's prompt */
  note: string;
}

export interface FlowResult {
  flow: PlannedFlow;
  outcome: FlowOutcome;
  /** why the flow ended this way — a finish reason, a cap being hit, or an origin-guard block */
  reason: string;
  steps: StepLogEntry[];
}
