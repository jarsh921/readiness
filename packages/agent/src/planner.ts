import fs from "node:fs/promises";
import path from "node:path";
import { globby } from "globby";
import type { LlmClient, PlanFlowsResult } from "./llmClient.js";
import type { CostTracker } from "./costTracker.js";

const ROUTE_GLOBS = ["app/**/page.tsx", "app/**/route.ts", "pages/**/*.tsx", "src/app/**/page.tsx", "src/pages/**/*.tsx"];
const GENERIC_NODE_SOURCE_GLOBS = ["src/**/*.{ts,tsx,js,jsx}", "*.{ts,tsx,js,jsx}"];
const PYTHON_SOURCE_GLOBS = ["**/*.py"];
const IGNORE_GLOBS = ["**/node_modules/**", "**/__pycache__/**", "**/.venv/**", "**/venv/**", "**/env/**"];
const ENTRYPOINT_FILENAMES = new Set(["app.tsx", "app.jsx", "app.ts", "app.js", "main.py"]);

const MAX_FILES_LISTED = 60;
const MAX_ENTRYPOINT_FILES = 2;
const MAX_ENTRYPOINT_CHARS = 3000;

// Deliberately reads the repo directly rather than depending on
// @readiness/scanner's RepoHandle — that abstraction lives inside scanner's
// internals (not its public exports), and planning only needs package.json
// + a source-file listing, not the full repo-reading contract.
export async function planFlows(repoRoot: string, llmClient: LlmClient, costTracker: CostTracker): Promise<PlanFlowsResult> {
  const repoSummary = await buildRepoSummary(repoRoot);
  const result = await llmClient.planFlows({ repoSummary });
  costTracker.record(result.usage);
  return result;
}

async function buildRepoSummary(repoRoot: string): Promise<string> {
  const pkg = await readPackageJson(repoRoot);

  let files = await globby(ROUTE_GLOBS, { cwd: repoRoot, gitignore: true, ignore: IGNORE_GLOBS });
  let label = "Route files";

  if (files.length === 0) {
    // No Next.js-shaped route files — not necessarily a problem, just not a
    // Next.js app (a Vite SPA, a FastAPI service, ...). Fall back to a
    // broader source listing so the planner has SOME real signal instead of
    // guessing generic boilerplate. Found live: without this, planning
    // against a custom Vite app hallucinated a stock create-vite starter's
    // "counter button" and "docs links" flows instead of what was actually
    // on the page.
    const isPython = await hasRequirementsFile(repoRoot);
    files = await globby(isPython ? PYTHON_SOURCE_GLOBS : GENERIC_NODE_SOURCE_GLOBS, { cwd: repoRoot, gitignore: true, ignore: IGNORE_GLOBS });
    label = "Source files";
  }

  const lines = [
    `App name: ${pkg.name ?? "(unknown)"}`,
    pkg.description ? `Description: ${pkg.description}` : undefined,
    "",
    `${label} (${files.length}${files.length > MAX_FILES_LISTED ? `, showing first ${MAX_FILES_LISTED}` : ""}):`,
    ...files.slice(0, MAX_FILES_LISTED).map((f) => `  ${f}`),
  ].filter((line): line is string => line !== undefined);

  const entrypoints = await readEntrypointExcerpts(repoRoot, files);
  if (entrypoints.length > 0) {
    lines.push("", "Key file contents (ground flow planning in what's actually there, not assumed boilerplate):");
    for (const { file, content } of entrypoints) {
      lines.push("", `--- ${file} ---`, content);
    }
  }

  return lines.join("\n");
}

async function readEntrypointExcerpts(repoRoot: string, files: string[]): Promise<Array<{ file: string; content: string }>> {
  const candidates = files.filter((f) => ENTRYPOINT_FILENAMES.has(path.basename(f).toLowerCase())).slice(0, MAX_ENTRYPOINT_FILES);

  const results: Array<{ file: string; content: string }> = [];
  for (const file of candidates) {
    try {
      const raw = await fs.readFile(path.join(repoRoot, file), "utf8");
      const content = raw.length > MAX_ENTRYPOINT_CHARS ? `${raw.slice(0, MAX_ENTRYPOINT_CHARS)}\n... (truncated)` : raw;
      results.push({ file, content });
    } catch {
      // unreadable — skip rather than fail the whole planning pass
    }
  }
  return results;
}

async function hasRequirementsFile(repoRoot: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(repoRoot);
    return entries.some((e) => /^requirements.*\.txt$/i.test(e));
  } catch {
    return false;
  }
}

async function readPackageJson(repoRoot: string): Promise<{ name?: string; description?: string }> {
  try {
    const raw = await fs.readFile(path.join(repoRoot, "package.json"), "utf8");
    return JSON.parse(raw) as { name?: string; description?: string };
  } catch {
    return {};
  }
}
