import type { Finding, RepoHandle } from "@readiness/core";
import type { FixResult } from "./index.js";
import { computeHeadersInsertion } from "./addSecurityHeaders.js";
import { ERROR_BOUNDARY_TEMPLATE } from "./addErrorBoundary.js";
import { computeEnvExampleInsertion } from "./addEnvExample.js";
import { computeSentryScaffoldFiles } from "./addSentryScaffold.js";

const NEXT_CONFIG_CANDIDATES = ["next.config.js", "next.config.mjs", "next.config.ts"];

export interface FixedFile {
  path: string;
  newContent: string;
}

export interface ComputeFixesForPRResult {
  fixResults: FixResult[];
  changedFiles: FixedFile[];
}

/**
 * PR-flow counterpart to applyFixes — reads via a RepoHandle (e.g. a GitHub
 * tarball fetched entirely in memory, no real disk) and collects
 * {path, newContent} pairs instead of writing anywhere. Calls the same pure
 * compute functions applyFixes's own fix functions call internally
 * (computeHeadersInsertion, computeEnvExampleInsertion,
 * computeSentryScaffoldFiles, the ERROR_BOUNDARY_TEMPLATE constant), so both
 * write paths — real disk (CLI/MCP) and this one (hosted app's PR flow) —
 * produce identical file content from identical findings.
 */
export async function computeFixesForPR(findings: Finding[], repo: RepoHandle): Promise<ComputeFixesForPRResult> {
  const checkIds = new Set(findings.map((f) => f.checkId));
  const fixResults: FixResult[] = [];
  const changedFiles: FixedFile[] = [];

  if (checkIds.has("security.missing-headers")) {
    fixResults.push(await computeSecurityHeadersFix(repo, changedFiles));
  }
  if (checkIds.has("reliability.missing-error-boundary")) {
    fixResults.push(await computeErrorBoundaryFix(repo, changedFiles));
  }
  if (checkIds.has("security.exposed-secrets")) {
    const secretFindings = findings.filter((f) => f.checkId === "security.exposed-secrets");
    fixResults.push(await computeEnvExampleFix(repo, secretFindings, changedFiles));
  }
  if (checkIds.has("observability.no-error-monitoring")) {
    fixResults.push(await computeSentryScaffoldFix(repo, changedFiles));
  }

  return { fixResults, changedFiles };
}

async function computeSecurityHeadersFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "security.missing-headers";

  const configFile = await findExistingFile(repo, NEXT_CONFIG_CANDIDATES);
  if (!configFile) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no next.config.js/.mjs found" };
  }

  const originalContent = (await repo.readFile(configFile))!;
  const computed = computeHeadersInsertion(originalContent);
  if (!computed.applicable) {
    return { checkId, files: [configFile], applied: false, skipped: true, reason: computed.reason };
  }

  changedFiles.push({ path: configFile, newContent: computed.newContent });
  return { checkId, files: [configFile], applied: true, skipped: false };
}

async function computeErrorBoundaryFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "reliability.missing-error-boundary";

  const hasSrcApp = (await repo.glob(["src/app/**"])).length > 0;
  const target = hasSrcApp ? "src/app/error.tsx" : "app/error.tsx";

  if ((await repo.readFile(target)) !== undefined) {
    return { checkId, files: [target], applied: false, skipped: true, reason: `${target} already exists` };
  }

  changedFiles.push({ path: target, newContent: ERROR_BOUNDARY_TEMPLATE });
  return { checkId, files: [target], applied: true, skipped: false };
}

async function computeEnvExampleFix(repo: RepoHandle, secretFindings: Finding[], changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "security.exposed-secrets";

  const existingEnvExample = await repo.readFile(".env.example");
  const existingGitignore = await repo.readFile(".gitignore");
  const computed = computeEnvExampleInsertion(existingEnvExample, existingGitignore, secretFindings);

  if (computed.files.length === 0) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no env vars to scaffold — none derivable from findings, or already present" };
  }

  if (computed.envExampleContent !== undefined) changedFiles.push({ path: ".env.example", newContent: computed.envExampleContent });
  if (computed.gitignoreContent !== undefined) changedFiles.push({ path: ".gitignore", newContent: computed.gitignoreContent });

  return { checkId, files: computed.files, applied: true, skipped: false };
}

async function computeSentryScaffoldFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "observability.no-error-monitoring";

  const packageJsonRaw = await repo.readFile("package.json");
  if (packageJsonRaw === undefined) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no package.json found — this fix only supports Node.js/npm projects" };
  }

  const hasClientConfig = (await repo.readFile("sentry.client.config.ts")) !== undefined;
  const hasServerConfig = (await repo.readFile("sentry.server.config.ts")) !== undefined;
  const computedFiles = computeSentryScaffoldFiles({ hasClientConfig, hasServerConfig, packageJsonRaw });

  if (computedFiles.length === 0) {
    return { checkId, files: [], applied: false, skipped: true, reason: "Sentry config/dependency already present" };
  }

  for (const file of computedFiles) changedFiles.push({ path: file.path, newContent: file.content });
  return { checkId, files: computedFiles.map((f) => f.path), applied: true, skipped: false };
}

async function findExistingFile(repo: RepoHandle, candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    if ((await repo.readFile(candidate)) !== undefined) return candidate;
  }
  return undefined;
}
