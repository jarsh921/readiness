import type { Finding, RepoHandle } from "@readiness/core";
import type { FixResult } from "./index.js";
import { computeHeadersInsertion } from "./addSecurityHeaders.js";
import { computeNetlifyHeadersInsertion } from "./addNetlifyHeaders.js";
import { computeVercelHeadersInsertion } from "./addVercelHeaders.js";
import { ERROR_BOUNDARY_TEMPLATE } from "./addErrorBoundary.js";
import { computeEnvExampleInsertion } from "./addEnvExample.js";
import {
  computeSentryScaffoldFiles,
  computeSentryConfigWrap,
  computePythonSentryScaffold,
  computeMavenSentryDependencyInsert,
  computeDotnetSentryDependencyInsert,
  computeCargoSentryDependencyInsert,
} from "./addSentryScaffold.js";
import { computeCiWorkflowFile } from "./addCiPipelineScaffold.js";
import { CI_CONFIG_GLOBS } from "../checks/reliability/ciPipeline.js";
import { computeCrashHandlerInsertion } from "./addProcessCrashHandler.js";
import { findServerEntryFileViaRepo } from "../util/findServerEntryFile.js";
import { NOT_FOUND_PAGE_TEMPLATE } from "./addNotFoundPage.js";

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
  if (checkIds.has("reliability.missing-ci-pipeline")) {
    fixResults.push(await computeCiPipelineFix(repo, changedFiles));
  }
  if (checkIds.has("reliability.missing-process-crash-handler")) {
    fixResults.push(await computeProcessCrashHandlerFix(repo, changedFiles));
  }
  // Only the ":next" finding variant is fixable (the plain ":404" variant
  // covers every other framework, which has no fixed scaffold convention to
  // target) — checked against the actual finding id present, not just
  // checkId presence, unlike every dispatch above this one.
  if (findings.some((f) => f.id === "functional.generic-error-page:next")) {
    fixResults.push(await computeNotFoundPageFix(repo, changedFiles));
  }

  return { fixResults, changedFiles };
}

/**
 * PR-flow counterpart to applySecurityHeadersFix's orchestrator — same
 * Next.js → Netlify → Vercel try-order, same files.length===0-vs-not
 * "wrong platform" vs "right platform, couldn't apply" convention, just
 * built from RepoHandle reads and changedFiles writes instead of real fs.
 */
async function computeSecurityHeadersFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const nextResult = await computeNextHeadersFix(repo, changedFiles);
  if (nextResult.files.length > 0 || !nextResult.skipped) return nextResult;

  const netlifyResult = await computeNetlifyHeadersFix(repo, changedFiles);
  if (netlifyResult.files.length > 0 || !netlifyResult.skipped) return netlifyResult;

  const vercelResult = await computeVercelHeadersFix(repo, changedFiles);
  if (vercelResult.files.length > 0 || !vercelResult.skipped) return vercelResult;

  return {
    checkId: "security.missing-headers",
    files: [],
    applied: false,
    skipped: true,
    reason: "no next.config.js/.mjs, netlify.toml, or vercel.json found — set these headers manually at wherever this app is served from",
  };
}

async function computeNextHeadersFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "security.missing-headers";

  const configFile = await findExistingFile(repo, NEXT_CONFIG_CANDIDATES);
  if (!configFile) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no next.config.js/.mjs found" };
  }

  const originalContent = (await currentContent(repo, changedFiles, configFile))!;
  const computed = computeHeadersInsertion(originalContent);
  if (!computed.applicable) {
    return { checkId, files: [configFile], applied: false, skipped: true, reason: computed.reason };
  }

  setChangedFile(changedFiles, configFile, computed.newContent);
  return { checkId, files: [configFile], applied: true, skipped: false };
}

async function computeNetlifyHeadersFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "security.missing-headers";

  if ((await repo.readFile("netlify.toml")) === undefined) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no netlify.toml found" };
  }

  const hasPublicDir = (await repo.glob(["public/**"])).length > 0;
  const target = hasPublicDir ? "public/_headers" : "_headers";

  const existingContent = await currentContent(repo, changedFiles, target);
  const computed = computeNetlifyHeadersInsertion(existingContent);
  if (!computed.applicable) {
    return { checkId, files: [target], applied: false, skipped: true, reason: computed.reason };
  }

  setChangedFile(changedFiles, target, computed.newContent);
  return { checkId, files: [target], applied: true, skipped: false };
}

async function computeVercelHeadersFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "security.missing-headers";
  const target = "vercel.json";

  const originalContent = await currentContent(repo, changedFiles, target);
  if (originalContent === undefined) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no vercel.json found" };
  }

  const computed = computeVercelHeadersInsertion(originalContent);
  if (!computed.applicable) {
    return { checkId, files: [target], applied: false, skipped: true, reason: computed.reason };
  }

  setChangedFile(changedFiles, target, computed.newContent);
  return { checkId, files: [target], applied: true, skipped: false };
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
  const requirementsRaw = await repo.readFile("requirements.txt");
  const pomRaw = await repo.readFile("pom.xml");
  const csprojFiles = await repo.glob(["**/*.csproj"]);
  const cargoTomlFiles = await repo.glob(["**/Cargo.toml"]);

  if (
    packageJsonRaw === undefined &&
    requirementsRaw === undefined &&
    pomRaw === undefined &&
    csprojFiles.length === 0 &&
    cargoTomlFiles.length === 0
  ) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no supported ecosystem (npm/pip/Maven/.NET/Rust) detected in the repo" };
  }

  const files: string[] = [];
  const partialReasons: string[] = [];

  if (packageJsonRaw !== undefined) {
    const hasClientConfig = (await repo.readFile("sentry.client.config.ts")) !== undefined;
    const hasServerConfig = (await repo.readFile("sentry.server.config.ts")) !== undefined;
    const hasEdgeConfig = (await repo.readFile("sentry.edge.config.ts")) !== undefined;
    const hasInstrumentation = (await repo.readFile("instrumentation.ts")) !== undefined || (await repo.readFile("instrumentation.js")) !== undefined;
    const computedFiles = computeSentryScaffoldFiles({ hasClientConfig, hasServerConfig, hasEdgeConfig, hasInstrumentation, packageJsonRaw });

    const configFile = await findExistingFile(repo, NEXT_CONFIG_CANDIDATES);
    // Read via currentContent, not repo.readFile directly — if the
    // security-headers fix already ran this same pass and touched this
    // file, its change lives in changedFiles, not in the (read-only,
    // never-mutated) RepoHandle. Reading straight from repo here would
    // silently discard that change once this fix's own result for the same
    // path got pushed too.
    const configContent = configFile ? await currentContent(repo, changedFiles, configFile) : undefined;
    const configWrap = configContent !== undefined ? computeSentryConfigWrap(configContent) : { applicable: false as const, reason: "no next.config.js/.mjs/.ts found" };

    for (const file of computedFiles) changedFiles.push({ path: file.path, newContent: file.content });
    files.push(...computedFiles.map((f) => f.path));

    if (configWrap.applicable && configFile) {
      setChangedFile(changedFiles, configFile, configWrap.newContent);
      files.push(configFile);
    } else if (computedFiles.length > 0) {
      // Same rationale as applySentryScaffoldFix: without the next.config
      // wrap, client-side error capture silently never starts.
      partialReasons.push(
        `couldn't automatically wrap next.config: ${configWrap.reason}. Client-side error capture won't work until next.config's export is wrapped in withSentryConfig() — add it manually`,
      );
    }
  }

  if (requirementsRaw !== undefined) {
    const hasInitFile = (await repo.readFile("sentry_init.py")) !== undefined;
    for (const file of computePythonSentryScaffold({ requirementsRaw, hasInitFile })) {
      changedFiles.push({ path: file.path, newContent: file.content });
      files.push(file.path);
    }
  }

  if (pomRaw !== undefined) {
    const mavenResult = computeMavenSentryDependencyInsert(pomRaw);
    if (mavenResult.applicable) {
      setChangedFile(changedFiles, "pom.xml", mavenResult.newContent);
      files.push("pom.xml");
    } else if (mavenResult.reason !== "a Sentry dependency already appears in pom.xml") {
      partialReasons.push(`pom.xml: ${mavenResult.reason}`);
    }
  }

  if (csprojFiles.length === 1) {
    const csprojPath = csprojFiles[0];
    const csprojRaw = (await repo.readFile(csprojPath)) ?? "";
    const dotnetResult = computeDotnetSentryDependencyInsert(csprojRaw);
    if (dotnetResult.applicable) {
      setChangedFile(changedFiles, csprojPath, dotnetResult.newContent);
      files.push(csprojPath);
    } else if (dotnetResult.reason !== "a Sentry package reference already appears in this .csproj") {
      partialReasons.push(`${csprojPath}: ${dotnetResult.reason}`);
    }
  } else if (csprojFiles.length > 1) {
    partialReasons.push(`found ${csprojFiles.length} .csproj files — can't safely guess which project is the web app; add the Sentry.AspNetCore PackageReference manually`);
  }

  if (cargoTomlFiles.length > 0) {
    // Same ambiguity policy as applySentryScaffoldFix's real-fs twin: a
    // single Cargo.toml is unambiguous; a workspace targets its root only
    // if that root itself declares [dependencies] (a real crate, not a
    // pure virtual workspace manifest), otherwise declines.
    let target: string | undefined;
    if (cargoTomlFiles.length === 1) {
      target = cargoTomlFiles[0];
    } else if (cargoTomlFiles.includes("Cargo.toml")) {
      const rootContent = (await repo.readFile("Cargo.toml")) ?? "";
      if (/^\[dependencies\]$/m.test(rootContent)) target = "Cargo.toml";
    }

    if (target) {
      const cargoTomlRaw = (await repo.readFile(target)) ?? "";
      const cargoResult = computeCargoSentryDependencyInsert(cargoTomlRaw);
      if (cargoResult.applicable) {
        setChangedFile(changedFiles, target, cargoResult.newContent);
        files.push(target);
      } else if (cargoResult.reason !== "a sentry dependency already appears in this Cargo.toml") {
        partialReasons.push(`${target}: ${cargoResult.reason}`);
      }
    } else if (cargoTomlFiles.length > 1) {
      partialReasons.push(
        `found ${cargoTomlFiles.length} Cargo.toml files (a workspace) with no root [dependencies] table — can't safely guess which member crate is the entry point; add the sentry crate manually`,
      );
    }
  }

  if (files.length === 0) {
    const reason = partialReasons.length > 0 ? partialReasons.join("; ") : "Sentry config/dependency already present";
    return { checkId, files: [], applied: false, skipped: true, reason };
  }

  return {
    checkId,
    files,
    applied: true,
    skipped: false,
    reason: partialReasons.length > 0 ? `wrote ${files.length} file(s), but ${partialReasons.join("; and ")}.` : undefined,
  };
}

async function computeCiPipelineFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "reliability.missing-ci-pipeline";

  const existingCiFiles = await repo.glob(CI_CONFIG_GLOBS);
  if (existingCiFiles.length > 0) {
    // Same "found but no tests" case ciPipeline.ts's own second finding
    // covers — no automated fix for editing an unknown, arbitrary existing
    // CI file safely, so this only ever targets "no CI at all".
    return { checkId, files: [], applied: false, skipped: true, reason: "a CI config already exists — see its own finding for whether it runs tests" };
  }

  const packageJsonRaw = await repo.readFile("package.json");
  const hasNpm = packageJsonRaw !== undefined;
  const npmScripts = hasNpm ? readNpmScriptsFromRaw(packageJsonRaw) : {};
  const hasNpmLockfile = (await repo.readFile("package-lock.json")) !== undefined;

  const requirementsMatches = await repo.glob(["**/requirements*.txt"]);
  const requirementsPath = requirementsMatches[0];
  const pipHasPytest = requirementsPath ? /pytest/i.test((await repo.readFile(requirementsPath)) ?? "") : false;

  const pomMatches = await repo.glob(["**/pom.xml"]);
  const pomPath = pomMatches[0];

  const slnMatches = await repo.glob(["**/*.sln"]);
  const csprojMatches = await repo.glob(["**/*.csproj"]);
  const dotnetProjectPath = slnMatches[0] ?? csprojMatches[0];

  const workflow = computeCiWorkflowFile({ hasNpm, hasNpmLockfile, npmScripts, requirementsPath, pipHasPytest, pomPath, dotnetProjectPath });
  if (!workflow) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no supported ecosystem (npm/pip/Maven/.NET) detected" };
  }

  changedFiles.push({ path: workflow.path, newContent: workflow.content });
  return { checkId, files: [workflow.path], applied: true, skipped: false };
}

async function computeProcessCrashHandlerFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "reliability.missing-process-crash-handler";

  const target = await findServerEntryFileViaRepo(repo);
  if (!target) {
    return {
      checkId,
      files: [],
      applied: false,
      skipped: true,
      reason: 'couldn\'t determine the server\'s entry file (checked package.json\'s "main" and common filenames) — add the handler manually to wherever your server starts',
    };
  }

  const existingContent = (await currentContent(repo, changedFiles, target))!;
  const { newContent } = computeCrashHandlerInsertion(existingContent);
  setChangedFile(changedFiles, target, newContent);

  return { checkId, files: [target], applied: true, skipped: false };
}

async function computeNotFoundPageFix(repo: RepoHandle, changedFiles: FixedFile[]): Promise<FixResult> {
  const checkId = "functional.generic-error-page";

  const hasSrcApp = (await repo.glob(["src/app/**"])).length > 0;
  const target = hasSrcApp ? "src/app/not-found.tsx" : "app/not-found.tsx";

  if ((await currentContent(repo, changedFiles, target)) !== undefined) {
    return { checkId, files: [target], applied: false, skipped: true, reason: `${target} already exists` };
  }

  changedFiles.push({ path: target, newContent: NOT_FOUND_PAGE_TEMPLATE });
  return { checkId, files: [target], applied: true, skipped: false };
}

function readNpmScriptsFromRaw(packageJsonRaw: string): Record<string, string> {
  try {
    const pkg = JSON.parse(packageJsonRaw) as Record<string, unknown>;
    const scripts = pkg.scripts;
    return scripts && typeof scripts === "object" ? (scripts as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function findExistingFile(repo: RepoHandle, candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    if ((await repo.readFile(candidate)) !== undefined) return candidate;
  }
  return undefined;
}

/**
 * A later fix's view of a file must include any earlier fix's own change to
 * it this same pass — repo itself is read-only and never reflects those.
 * Exported for generateLlmFix.ts, which needs the same "see prior fixes in
 * this batch" behavior when two LLM-eligible findings touch the same file.
 */
export async function currentContent(repo: RepoHandle, changedFiles: FixedFile[], path: string): Promise<string | undefined> {
  const already = changedFiles.find((f) => f.path === path);
  if (already) return already.newContent;
  return repo.readFile(path);
}

/**
 * Updates an existing changedFiles entry in place instead of pushing a
 * duplicate, so two fixes touching the same path (e.g. next.config.js)
 * compose instead of one silently clobbering the other. Exported for
 * computeLlmFixesForPR.ts and the create-fix-pr route, which merge this
 * function's deterministic output with the LLM path's own changedFiles into
 * one PR.
 */
export function setChangedFile(changedFiles: FixedFile[], path: string, newContent: string): void {
  const existing = changedFiles.find((f) => f.path === path);
  if (existing) {
    existing.newContent = newContent;
  } else {
    changedFiles.push({ path, newContent });
  }
}
