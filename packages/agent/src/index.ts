import { chromium } from "playwright";
import { createLocalRepoReader } from "@readiness/scanner";
import { startLocalServer } from "./server/startLocalServer.js";
import { installOriginGuard } from "./originGuard.js";
import { createPlaywrightPageDriver } from "./pageState.js";
import { planFlows } from "./planner.js";
import { buildRepoSummary } from "./repoSummary.js";
import { runFlow } from "./automator.js";
import { CostTracker } from "./costTracker.js";
import { AnthropicLlmClient, type LlmClient } from "./llmClient.js";
import { isHtmlContentType } from "./httpUtils.js";
import type { FlowResult } from "./types.js";

export * from "./types.js";
export * from "./toFindings.js";
export type { LlmClient } from "./llmClient.js";
export { isHtmlContentType } from "./httpUtils.js";
export * from "./runAgainstUrl.js";

const DEFAULT_COST_CEILING_USD = 1.0;

export interface RunAgentTestsOptions {
  repoRoot: string;
  /** injectable for tests; defaults to a real Anthropic-backed client */
  llmClient?: LlmClient;
  costCeilingUsd?: number;
}

/**
 * Plans a handful of user flows for the app at repoRoot, then drives a real
 * browser through each one against a local server this function starts and
 * owns — never against a user-supplied URL. See originGuard.ts for the
 * network-layer enforcement of that boundary.
 */
export async function runAgentTests(options: RunAgentTestsOptions): Promise<FlowResult[]> {
  const llmClient = options.llmClient ?? new AnthropicLlmClient();
  const costTracker = new CostTracker(options.costCeilingUsd ?? DEFAULT_COST_CEILING_USD);

  const server = await startLocalServer(options.repoRoot);
  try {
    const reader = createLocalRepoReader(options.repoRoot);
    const repoSummary = await buildRepoSummary(reader);
    const planResult = await planFlows(repoSummary, llmClient, costTracker);
    if (planResult.refused || planResult.flows.length === 0) {
      return [];
    }

    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext();
      const originGuardState = await installOriginGuard(context, new URL(server.baseUrl).origin);

      const results: FlowResult[] = [];
      for (const flow of planResult.flows) {
        if (!costTracker.hasBudget()) {
          results.push({
            flow,
            outcome: "inconclusive",
            reason: "cost ceiling reached before this flow could run",
            steps: [],
          });
          continue;
        }

        const page = await context.newPage();
        try {
          const response = await page.goto(new URL(flow.startingPath, server.baseUrl).toString(), {
            waitUntil: "domcontentloaded",
            timeout: 15_000,
          });

          // Found live against a pure JSON API backend (FastAPI with no
          // HTML templates): the planner can still invent browser-shaped
          // flows for endpoints that only ever return JSON, and the
          // automator would then correctly report "no interactive
          // elements" — technically accurate, but that's a category
          // mismatch (no browsable UI here at all), not an app bug. Catch
          // it deterministically before spending automator calls on a
          // flow that can never succeed.
          const contentType = response?.headers()["content-type"] ?? "";
          if (!isHtmlContentType(contentType)) {
            results.push({
              flow,
              outcome: "inconclusive",
              reason:
                `${flow.startingPath} returned "${contentType || "an unrecognized content type"}", not HTML — ` +
                "this looks like a JSON/API endpoint with no browsable UI to test, not an app bug.",
              steps: [],
            });
            continue;
          }

          const pageDriver = createPlaywrightPageDriver(page);
          results.push(await runFlow({ flow, pageDriver, llmClient, costTracker, originGuardState }));
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          results.push({ flow, outcome: "inconclusive", reason: `could not start flow: ${message}`, steps: [] });
        } finally {
          await page.close();
        }

        // The blocked flag is shared context state — clear it between flows
        // so one blocked flow doesn't poison every flow that runs after it.
        originGuardState.blocked = false;
        originGuardState.blockedUrl = undefined;
      }

      return results;
    } finally {
      await browser.close();
    }
  } finally {
    await server.stop();
  }
}
