import { chromium } from "playwright-core";
import type { RepoReader } from "@readiness/core";
import { localLaunchOptions, type ChromiumLaunch } from "@readiness/scanner";
import { installOriginGuard } from "./originGuard.js";
import { createPlaywrightPageDriver } from "./pageState.js";
import { planFlows } from "./planner.js";
import { buildRepoSummary, NO_REPO_CONTEXT_SUMMARY } from "./repoSummary.js";
import { runFlow } from "./automator.js";
import { CostTracker } from "./costTracker.js";
import { AnthropicLlmClient, type LlmClient } from "./llmClient.js";
import { isHtmlContentType } from "./httpUtils.js";
import type { FlowResult } from "./types.js";

export interface RunAgentTestsAgainstUrlOptions {
  baseUrl: string;
  /** from a zip upload, if given — improves planning quality, never required */
  repo?: RepoReader;
  /** injectable for tests; defaults to a real Anthropic-backed client */
  llmClient?: LlmClient;
  /** required (unlike runAgentTests's default) — a caller pointing this at arbitrary hosted infra must be deliberate about spend */
  costCeilingUsd: number;
  /** required — fill/select are structurally unavailable to the model when true; see ReadOnlyStepDecisionSchema */
  readOnly: boolean;
  chromiumLaunch?: ChromiumLaunch;
  /** epoch ms; a hard wall the $ cost ceiling alone doesn't protect against (e.g. Vercel's maxDuration) */
  deadlineAt?: number;
}

/**
 * Plans a handful of flows, then drives a real browser through each one
 * against a URL that ALREADY EXISTS AND IS ALREADY RUNNING — never builds or
 * starts anything from source. This is the structural difference from
 * runAgentTests (index.ts): that function always calls startLocalServer,
 * executing the target repo's own build/start scripts, which is safe only
 * because the CLI/MCP callers own a disposable local server. This function
 * is for the hosted app, where the target is a live URL a visitor submitted
 * — possibly not even one they control — so it never executes anything
 * beyond navigating a browser to pages that already exist.
 */
export interface RunAgentTestsAgainstUrlResult {
  flowResults: FlowResult[];
  /** total real spend across planning + every flow this run, regardless of outcome — callers that bill per-run (e.g. the hosted app's account-quota path) need the actual number, not just the cost ceiling. */
  totalSpentUsd: number;
}

export async function runAgentTestsAgainstUrl(options: RunAgentTestsAgainstUrlOptions): Promise<RunAgentTestsAgainstUrlResult> {
  const llmClient = options.llmClient ?? new AnthropicLlmClient();
  const costTracker = new CostTracker(options.costCeilingUsd);

  const repoSummary = options.repo ? await buildRepoSummary(options.repo) : NO_REPO_CONTEXT_SUMMARY;
  const planResult = await planFlows(repoSummary, llmClient, costTracker, { readOnly: options.readOnly });
  if (planResult.refused || planResult.flows.length === 0) {
    return { flowResults: [], totalSpentUsd: costTracker.totalSpent };
  }

  const { launchOptions } = options.chromiumLaunch ?? (await localLaunchOptions());
  const browser = await chromium.launch(launchOptions);
  try {
    const context = await browser.newContext();
    const originGuardState = await installOriginGuard(context, new URL(options.baseUrl).origin);

    const results: FlowResult[] = [];
    for (const flow of planResult.flows) {
      if (!costTracker.hasBudget()) {
        results.push({ flow, outcome: "inconclusive", reason: "cost ceiling reached before this flow could run", steps: [] });
        continue;
      }
      if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) {
        results.push({ flow, outcome: "inconclusive", reason: "time budget reached before this flow could run", steps: [] });
        continue;
      }

      const page = await context.newPage();
      try {
        const response = await page.goto(new URL(flow.startingPath, options.baseUrl).toString(), {
          waitUntil: "domcontentloaded",
          timeout: 15_000,
        });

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
        results.push(await runFlow({ flow, pageDriver, llmClient, costTracker, originGuardState, readOnly: options.readOnly }));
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

    return { flowResults: results, totalSpentUsd: costTracker.totalSpent };
  } finally {
    await browser.close();
  }
}
