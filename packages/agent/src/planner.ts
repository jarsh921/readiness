import type { LlmClient, PlanFlowsResult } from "./llmClient.js";
import type { CostTracker } from "./costTracker.js";

export async function planFlows(
  repoSummary: string,
  llmClient: LlmClient,
  costTracker: CostTracker,
  opts: { readOnly?: boolean } = {},
): Promise<PlanFlowsResult> {
  const result = await llmClient.planFlows({ repoSummary, readOnly: opts.readOnly });
  costTracker.record(result.usage);
  return result;
}
