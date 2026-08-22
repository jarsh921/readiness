import type { Finding, IntakeAnswers, LiveHandle, RepoHandle, ScanContext, ScanResult, SkippedCheck } from "@readiness/core";
import { readRepo } from "./repo/readRepo.js";
import { makeFetchPage } from "./live/fetchPage.js";
import { crawlSite } from "./live/crawler.js";
import type { ChromiumLaunch } from "./live/launchChromium.js";
import { runIntake, deriveIntakeFindings } from "./intake/index.js";
import { detectUncoveredProjects } from "./intake/detectUncoveredProjects.js";
import { CHECK_REGISTRY } from "./checks/registry.js";

export * from "./fix/index.js";
export * from "./fix/computeFixesForPR.js";
export * from "./fix/computeLlmFixesForPR.js";
export * from "./fix/generateLlmFix.js";
export * from "./fix/llmFixClient.js";
export * from "./fix/llmCost.js";
export * from "./fix/llmFixAllowlist.js";
export * from "./fix/regenerateLockfile.js";
export * from "./fix/writeTestSuiteFix.js";
export * from "./repo/materializeRepoToDisk.js";
export * from "./live/urlGuard.js";
export * from "./live/launchChromium.js";
export * from "./repo/readRepoFromZip.js";
export * from "./repo/readRepoFromGitHub.js";
export * from "./repo/localRepoReader.js";
export * from "./repo/overlayRepoHandle.js";
export * from "./github/mintInstallationToken.js";
export * from "./github/githubApiRequest.js";
export * from "./github/createFixPullRequest.js";
export * from "./github/findOpenFixPullRequest.js";
export * from "./github/createFindingsIssue.js";
export * from "./github/findOpenFindingsIssue.js";
export * from "./github/postCheckRun.js";
export * from "./github/postIssueComment.js";
export * from "./github/addCommitToFixPR.js";

export interface RunScanOptions {
  repoPath?: string;
  url?: string;
  yes: boolean;
  fix: boolean;
  dryRun: boolean;
  format: "table" | "json";
  sort: "risk" | "severity";
  /** Skips both terminal prompts and --yes defaults — for callers (e.g. apps/web) that already collected answers another way. */
  intakeAnswers?: IntakeAnswers;
  /** Browser launch options for the URL crawl. Defaults to localLaunchOptions() — hosted callers (apps/hosted) pass serverlessLaunchOptions() instead. */
  chromiumLaunch?: ChromiumLaunch;
  /** A pre-built RepoHandle (e.g. from readRepoFromZip) — takes precedence over repoPath. For callers with no real filesystem path (apps/hosted's zip upload, future GitHub-backed scanning). */
  repo?: RepoHandle;
}

export async function runScan(options: RunScanOptions): Promise<ScanResult> {
  if (!options.repoPath && !options.url && !options.repo) {
    throw new Error("runScan requires at least one of repoPath, repo, or url");
  }

  const repo = options.repo ?? (options.repoPath ? await readRepo(options.repoPath) : undefined);

  let live: LiveHandle | undefined;
  if (options.url) {
    const fetchPage = makeFetchPage(options.url);
    const crawlResult = await crawlSite(options.url, { chromiumLaunch: options.chromiumLaunch });
    live = { baseUrl: options.url, fetchPage, crawlResult };
  }

  const { intake, passiveSignals } = await runIntake({
    repo,
    live: live ? { baseUrl: live.baseUrl, fetchPage: live.fetchPage } : undefined,
    yes: options.yes,
    providedAnswers: options.intakeAnswers,
  });

  const ctx: ScanContext = {
    target: { repoPath: options.repoPath, url: options.url, hasRepo: !!repo },
    intake,
    passiveSignals,
    flags: { fix: options.fix, dryRun: options.dryRun, yes: options.yes, format: options.format, sort: options.sort },
  };

  const findings: Finding[] = [...deriveIntakeFindings()];
  const skipped: SkippedCheck[] = [];

  for (const check of CHECK_REGISTRY) {
    const missing = check.requires.filter((req) => (req === "repo" ? !repo : !live));
    if (missing.length > 0) {
      skipped.push({
        checkId: check.id,
        title: check.title,
        reason: `skipped — no --${missing[0]} target provided`,
      });
      continue;
    }

    if (check.applicableEcosystems && !check.applicableEcosystems.some((e) => passiveSignals.detectedEcosystems.includes(e))) {
      skipped.push({
        checkId: check.id,
        title: check.title,
        reason: `skipped — no ${check.applicableEcosystems.join("/")} project detected`,
      });
      continue;
    }

    const results = await check.run({ ctx, repo, live, priorFindings: findings });
    findings.push(...results);
  }

  const uncoveredProjects = options.repoPath ? await detectUncoveredProjects(options.repoPath) : [];

  return { findings, skipped, intake, passiveSignals, uncoveredProjects };
}
