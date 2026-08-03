import { z } from "zod";
import { runAgentTests, toFindings } from "@readiness/agent";
import { errorResult } from "./shared.js";

export const agentTestFlowsInputSchema = z.object({
  repoPath: z
    .string()
    .describe(
      "Absolute path to the local repo. Must already have dependencies installed: node_modules for npm apps " +
        "(Next.js, Vite, or anything with a start/preview/dev script), or a local venv (.venv/venv/env) for a " +
        "Python/FastAPI app. Flask and Django aren't supported yet.",
    ),
  costCeilingUsd: z.number().positive().optional().describe("Hard dollar ceiling for this pass. Defaults to $1.00."),
});

export type AgentTestFlowsInput = z.infer<typeof agentTestFlowsInputSchema>;

// Mutating — takes real browser actions (clicks, form fills) against a
// local server this tool starts and controls itself, never against a
// user-supplied URL (enforced inside @readiness/agent's origin guard).
// Costs real Anthropic API spend, bounded by costCeilingUsd.
export async function agentTestFlows(input: AgentTestFlowsInput) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return errorResult("ANTHROPIC_API_KEY is not set in this MCP server's environment — agent_test_flows requires it.");
  }

  try {
    const flowResults = await runAgentTests({ repoRoot: input.repoPath, costCeilingUsd: input.costCeilingUsd });
    const findings = toFindings(flowResults);

    const passed = flowResults.filter((r) => r.outcome === "pass").length;
    const failed = flowResults.filter((r) => r.outcome === "fail").length;
    const inconclusive = flowResults.filter((r) => r.outcome === "inconclusive").length;

    const lines = [`Agent flows: ${passed} passed, ${failed} failed, ${inconclusive} inconclusive.`, ""];
    if (findings.length === 0) {
      lines.push("No failed flows.");
    } else {
      findings.forEach((f, i) => {
        lines.push(`${i + 1}. ${f.title}`);
        lines.push(`   ${f.detail}`);
        lines.push("");
      });
    }

    return { content: [{ type: "text" as const, text: lines.join("\n").trim() }], isError: false };
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : "Agent test pass failed.");
  }
}
