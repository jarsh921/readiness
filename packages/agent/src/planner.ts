import fs from "node:fs/promises";
import path from "node:path";
import { globby } from "globby";
import type { LlmClient, PlanFlowsResult } from "./llmClient.js";
import type { CostTracker } from "./costTracker.js";

const ROUTE_GLOBS = ["app/**/page.tsx", "app/**/route.ts", "pages/**/*.tsx", "src/app/**/page.tsx", "src/pages/**/*.tsx"];
const MAX_ROUTES_LISTED = 60;

// Deliberately reads the repo directly rather than depending on
// @readiness/scanner's RepoHandle — that abstraction lives inside scanner's
// internals (not its public exports), and planning only needs package.json
// + a route-file listing, not the full repo-reading contract.
export async function planFlows(repoRoot: string, llmClient: LlmClient, costTracker: CostTracker): Promise<PlanFlowsResult> {
  const repoSummary = await buildRepoSummary(repoRoot);
  const result = await llmClient.planFlows({ repoSummary });
  costTracker.record(result.usage);
  return result;
}

async function buildRepoSummary(repoRoot: string): Promise<string> {
  const pkg = await readPackageJson(repoRoot);
  const routes = await globby(ROUTE_GLOBS, { cwd: repoRoot, gitignore: true, ignore: ["**/node_modules/**"] });

  const lines = [
    `App name: ${pkg.name ?? "(unknown)"}`,
    pkg.description ? `Description: ${pkg.description}` : undefined,
    "",
    `Route files (${routes.length}${routes.length > MAX_ROUTES_LISTED ? `, showing first ${MAX_ROUTES_LISTED}` : ""}):`,
    ...routes.slice(0, MAX_ROUTES_LISTED).map((r) => `  ${r}`),
  ].filter((line): line is string => line !== undefined);

  return lines.join("\n");
}

async function readPackageJson(repoRoot: string): Promise<{ name?: string; description?: string }> {
  try {
    const raw = await fs.readFile(path.join(repoRoot, "package.json"), "utf8");
    return JSON.parse(raw) as { name?: string; description?: string };
  } catch {
    return {};
  }
}
