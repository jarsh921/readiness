import type { Domain, Finding, RepoHandle, ScoredFinding } from "@readiness/core";
import {
  runScan,
  readRepoFromGitHub,
  computeFixesForPR,
  computeLlmFixesForPR,
  AnthropicLlmFixClient,
  LlmFixBudget,
  LLM_FIXABLE_CHECK_IDS,
  setChangedFile,
  type FixedFile,
  type FixResult,
  createFixPullRequest,
  findOpenFixPullRequest,
  regenerateLockfile,
  writeTestSuiteFix,
  writeCoverageTestFixes,
  githubApiRequest,
  postIssueComment,
} from "@readiness/scanner";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";
import { recordUsage, getEntitlement } from "./entitlements";
import { postLlmFixQuestions } from "./postLlmFixQuestions";
import { llmFixCeilingUsd, llmFixModel } from "./llmFixConfig";
import { getDismissedFindingIds } from "./dismissedFindings";
import { severityTier, effectiveSeverity } from "./severity";
import { logWarn } from "./log";

// Capped independently of the cost ceiling — bounds wall-clock time (each
// call is sequential, see computeLlmFixesForPR.ts) as much as spend, since
// the whole request (scan + every fix attempt + test-writing + lockfile
// regen + opening the PR) shares one route's maxDuration=300 budget.
// Raised from 8: found live that 8 was tight enough to regularly leave
// lower-priority-but-still-eligible findings (a second/third N+1 query, a
// CSRF finding, a locator-less form-validation finding) unattempted every
// single run even though the request finished with time and $ budget to
// spare — a full run of 8 (including several locator-less findings, each
// needing several read_file/list_files rounds) still landed well inside
// 300s. Not gospel — revisit with real timing data if a request starts
// timing out before finishing (see readiness scan + test-writing's own
// install/test timeouts for how much headroom this really has to share).
const MAX_LLM_FINDINGS_PER_PR = 12;

const SITE_URL = "https://theslopstopper.com";

// Same priority order PunchList.tsx groups the dashboard's own findings
// list by — security leads consistently across every surface this shows up
// on, not just the dashboard.
const DOMAIN_ORDER: Domain[] = ["security", "reliability", "observability", "functional", "accessibility"];
const DOMAIN_LABEL: Record<Domain, string> = {
  security: "Security",
  reliability: "Reliability",
  observability: "Observability",
  functional: "Functional",
  accessibility: "Accessibility",
};
const SEVERITY_EMOJI: Record<ReturnType<typeof severityTier>, string> = { red: "🔴", yellow: "🟡", green: "🟢" };

// checkIds that only ever get fixed via the paid LLM path — either the
// single-file-rewrite allowlist, or the separate test-writing fix (which
// isn't itself in LLM_FIXABLE_CHECK_IDS; see llmFixAllowlist.ts's own doc
// comment on why it's handled separately). Everything else's fixAvailable
// is either a free deterministic template or genuinely unfixable — neither
// of those is something a subscription unlocks, so this list is
// deliberately not "every finding with fixAvailable: false".
const AI_ONLY_FIXABLE_CHECK_IDS = new Set([...LLM_FIXABLE_CHECK_IDS, "functional.missing-test-coverage", "functional.coverage-report-analysis"]);

/**
 * A collapsible, domain-grouped rundown of every finding from this scan —
 * not just the ones this PR fixes — plus a link to the same report on the
 * site. Feedback was that a PR only listing what it addressed left everyone
 * else's findings invisible unless you went back to the dashboard; this
 * closes that gap directly in the PR body, which is where a reviewer's
 * already looking.
 *
 * showUpgradeNudge is true only for accounts the caller has already
 * determined are on the free tier (or unauthenticated) — it appends an
 * inline upsell next to findings that specifically need the paid AI-fix
 * path, since those are the ones a subscription would actually unlock.
 * Never true on the automatic push-triggered path (attemptAutoFixPR only
 * ever runs for already-paid accounts), so this only ever shows up on a
 * free-tier account's own manually-opened PR.
 */
export interface FullFindingsSection {
  lines: string[];
  readinessScore: number;
  findingCount: number;
}

// remediationTier ("green"/"yellow"/"red") is a REMEDIATION-EFFORT label
// (auto-fix/guided/decision), not a severity — printing it as a bare color
// word next to the severity dot (also red/yellow/green, but a DIFFERENT
// axis) reads as a contradiction whenever the two disagree, e.g. a
// severe-but-trivially-auto-fixable finding showing "🔴 green". Spelled out
// in plain English instead so the two axes never look like they're
// disagreeing about the same thing.
const REMEDIATION_LABEL: Record<Finding["remediationTier"], string> = {
  green: "auto-fixable",
  yellow: "guided fix",
  red: "needs a decision",
};

export function buildFullFindingsSection(
  findings: Finding[],
  owner: string,
  repoName: string,
  showUpgradeNudge: boolean,
  resolvedFindingIds: ReadonlySet<string> = new Set(),
): FullFindingsSection {
  if (findings.length === 0) return { lines: [], readinessScore: 100, findingCount: 0 };

  const ranked = rankByRiskReductionPerEffort(findings, { sort: "risk" });
  const readinessScore = computeReadinessScore(ranked);
  const reportUrl = `${SITE_URL}/report/${owner}/${repoName}`;
  const upgradeUrl = `${SITE_URL}/#pricing`;

  const sections = DOMAIN_ORDER.map((domain) => ({ domain, items: ranked.filter((f) => f.domain === domain) })).filter(
    (section) => section.items.length > 0,
  );

  const lines = [
    "---",
    "",
    "<details>",
    `<summary><strong>Full scan results — ${readinessScore}% readiness, ${ranked.length} finding${ranked.length === 1 ? "" : "s"}</strong></summary>`,
    "",
    ...(resolvedFindingIds.size > 0 ? ["✅ fixed in this PR · ⬜ still outstanding", ""] : []),
  ];
  for (const { domain, items } of sections) {
    lines.push(`**${DOMAIN_LABEL[domain]}**`);
    for (const f of items) {
      const resolved = resolvedFindingIds.has(f.id);
      const status = resolved ? "✅" : "⬜";
      const severityDot = SEVERITY_EMOJI[severityTier(effectiveSeverity(f))];
      // Only worth spelling out remediation effort, or offering the upgrade
      // nudge, for a finding this PR didn't already resolve.
      const detail = resolved ? "" : ` — ${REMEDIATION_LABEL[f.remediationTier]}`;
      const nudge = !resolved && showUpgradeNudge && AI_ONLY_FIXABLE_CHECK_IDS.has(f.checkId) ? ` — [want this fixed too?](${upgradeUrl})` : "";
      lines.push(`- ${status} ${severityDot} ${f.title}${detail}${nudge}`);
    }
    lines.push("");
  }
  lines.push("</details>", "", `📊 [View the full report](${reportUrl})`);
  return { lines, readinessScore, findingCount: ranked.length };
}

// For most checks, the bare checkId is a fine label — there's only ever one
// finding per repo. security.dependency-cves is the exception: a repo can
// have several vulnerable packages, each its own Finding sharing this same
// checkId, so two AI-fixed CVEs back to back rendered as a literal
// "security.dependency-cves, security.dependency-cves" that read like an
// accidental duplicate rather than two distinct fixes. The id already
// carries the package@version (see dependencyCves.ts's id construction:
// `security.dependency-cves:${ecosystem}:${packageName}@${version}`) — reuse
// it rather than re-deriving from title text.
function addressedLabel(finding: Finding): string {
  if (finding.checkId === "security.dependency-cves") {
    const packageAtVersion = finding.id.split(":").pop();
    return `${finding.checkId} (${packageAtVersion})`;
  }
  return finding.checkId;
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * "N auto-fixes" bundled a deterministic template fix and an LLM-authored
 * one under the same word, even though the PR body itself already draws a
 * hard line between them ("AI-generated fixes ... review carefully, these
 * were written by an LLM, not a template"). Splits the title the same way:
 * a fix-PR always has at least one of the two counts positive (this is
 * only ever called once allChangedFiles.length > 0 has already been
 * checked), so joining with "and" never produces an empty or dangling title.
 */
function fixPrTitle(deterministicCount: number, aiCount: number): string {
  const parts = [
    deterministicCount > 0 ? countLabel(deterministicCount, "auto-fix", "auto-fixes") : undefined,
    aiCount > 0 ? countLabel(aiCount, "AI fix", "AI fixes") : undefined,
  ].filter((part): part is string => part !== undefined);
  return `SlopStopper: apply ${parts.join(" and ")}`;
}

const UPDATED_RESULTS_MARKER = "🔄 Updated scan results";
const SUMMARY_LINE = /Full scan results — (\d+)% readiness, (\d+) finding/;

export interface ScanSummary {
  readinessScore: number;
  findingCount: number;
}

export function parseScanSummary(text: string): ScanSummary | undefined {
  const match = SUMMARY_LINE.exec(text);
  if (!match) return undefined;
  return { readinessScore: Number(match[1]), findingCount: Number(match[2]) };
}

/**
 * A repo can keep getting pushed to (and rescanned, including by a live URL
 * that only gets crawled asynchronously — see webhook/route.ts's deferred
 * path) after its fix PR is already open. findOpenFixPullRequest's "reuse
 * it" branch used to just stop there, silently discarding a scan that might
 * be materially different from what the PR's own body already says —
 * confirmed live: a fix PR's inline "Full scan results" text can end up
 * stuck at a stale, smaller count while /report/[owner]/[repo] (same
 * commit) correctly shows a larger, live-inclusive one. This posts a
 * follow-up comment when the freshly computed summary doesn't match the
 * last one this PR saw (its own body, or the last update comment if one was
 * already posted) — not on every reuse, which would spam the PR on every
 * unrelated push while it sits open.
 */
async function postUpdatedResultsIfChanged(
  token: string,
  owner: string,
  repoName: string,
  prNumber: number,
  findings: Finding[],
  showUpgradeNudge: boolean,
): Promise<void> {
  const current = buildFullFindingsSection(findings, owner, repoName, showUpgradeNudge);
  if (current.findingCount === 0) return;

  const [pr, comments] = await Promise.all([
    githubApiRequest<{ body: string | null }>(token, `/repos/${owner}/${repoName}/pulls/${prNumber}`),
    githubApiRequest<Array<{ body: string }>>(token, `/repos/${owner}/${repoName}/issues/${prNumber}/comments?per_page=100`),
  ]);

  const lastUpdateComment = [...comments].reverse().find((c) => c.body.includes(UPDATED_RESULTS_MARKER));
  const baseline = lastUpdateComment ? parseScanSummary(lastUpdateComment.body) : parseScanSummary(pr.body ?? "");

  if (baseline && baseline.readinessScore === current.readinessScore && baseline.findingCount === current.findingCount) {
    return;
  }

  await postIssueComment({
    token,
    owner,
    repo: repoName,
    prNumber,
    body: [
      `${UPDATED_RESULTS_MARKER} — a scan since this PR opened found a different picture:`,
      "",
      ...current.lines,
    ].join("\n"),
  });
}

export interface ComputeFixPRInput {
  token: string;
  owner: string;
  repoName: string;
  /** Caller has already checked rate-limit/entitlement — this just gates whether the LLM path runs at all. */
  includeLlmFixes: boolean;
  /** Required when includeLlmFixes is true — whose quota to bill and who gets AI-fix question comments. */
  accountId?: number;
  /** Caller has already determined this account (or anonymous caller) is on the free tier — shows an upgrade nudge next to findings only the paid AI-fix path could resolve. Defaults to false; never set alongside includeLlmFixes: true (see buildFullFindingsSection's own doc comment). */
  showUpgradeNudge?: boolean;
  /**
   * Skips this function's own repo fetch + scan (and the dismissed-findings
   * lookup) when the caller already has a fresh one on hand — the
   * push-triggered webhook path runs the free scan for the check run
   * moments earlier and can hand its result straight in, rather than
   * fetching and re-scanning the same repo state twice. Found live: for a
   * real ~40MB repo, that redundant second pass was a meaningful chunk of
   * why the whole auto-fix attempt ran long enough to hit the function's own
   * timeout. `findings` must already be filtered for dismissals (see
   * lib/dismissedFindings.ts) — this function trusts it rather than
   * re-filtering. Omit for a caller with no pre-existing scan (the manual
   * "Open PR" button), which still does its own fetch + scan + filter.
   */
  precomputed?: { repo: RepoHandle; findings: Finding[] };
}

export interface ComputeFixPRResult {
  opened: boolean;
  reused: boolean;
  prUrl?: string;
  filesChanged: string[];
  llmFixesIncluded: boolean;
  llmFixesSkippedReason?: string;
}

/**
 * The core "scan a repo, compute fixes, open a PR" logic shared by the
 * manual "Open PR with AI-generated fixes" button (create-fix-pr/route.ts)
 * and the automatic push-triggered flow (webhook/route.ts's push handler)
 * for subscribed accounts. Each caller owns its own gating/messaging
 * (session vs. webhook-resolved account, free-tier upsell copy, etc.) and
 * passes in only whether the LLM path should run at all — this function
 * doesn't re-check entitlement or rate limits itself.
 */
export async function computeFixPR(input: ComputeFixPRInput): Promise<ComputeFixPRResult> {
  // Cheap single API call before doing any of the expensive work below — if
  // a PR from a prior run is still open, reuse it (and skip the LLM path
  // entirely) rather than opening a duplicate.
  const existing = await findOpenFixPullRequest({ token: input.token, owner: input.owner, repo: input.repoName });

  let repo: RepoHandle;
  let findings: Finding[];
  if (input.precomputed) {
    ({ repo, findings } = input.precomputed);
  } else {
    ({ repo } = await readRepoFromGitHub(input.token, input.owner, input.repoName));
    const result = await runScan({ repo, yes: true, fix: false, dryRun: true, format: "json", sort: "risk" });

    // A finding confirmed "no change needed" (see lib/dismissedFindings.ts)
    // never gets fixed, asked about, or counted toward whether this run has
    // anything to do — dropped before either fix path even sees it, for
    // both the manual button and the automatic push trigger that share
    // this function.
    const dismissedIds = await getDismissedFindingIds(input.owner, input.repoName);
    findings = dismissedIds.size > 0 ? result.findings.filter((f) => !dismissedIds.has(f.id)) : result.findings;
  }

  if (existing) {
    // Best-effort, doesn't affect the response either way — reused:true is
    // correct regardless of whether the follow-up comment succeeds.
    try {
      await postUpdatedResultsIfChanged(input.token, input.owner, input.repoName, existing.number, findings, input.showUpgradeNudge ?? false);
    } catch (err) {
      logWarn("lib/computeFixPR", "failed to post updated scan results on existing PR", err);
    }
    return { opened: false, reused: true, prUrl: existing.prUrl, filesChanged: [], llmFixesIncluded: false };
  }

  const fixableFindings = findings.filter((f) => f.remediation.fixAvailable);
  const { changedFiles: deterministicChangedFiles } = await computeFixesForPR(fixableFindings, repo);

  let llmChangedFiles: FixedFile[] = [];
  let llmFixResults: FixResult[] = [];
  let eligibleForLlm: ScoredFinding[] = [];
  let llmFixesSkippedReason: string | undefined;

  if (input.includeLlmFixes && input.accountId !== undefined) {
    const model = llmFixModel();
    // Fetched fresh here rather than trusting the caller's own pre-check
    // (both callers already check remaining.llm_fix > 0 before ever getting
    // this far) — this is the entitlement this specific request's ceiling
    // and attempt cap actually get computed from, so it needs to be
    // current, not a snapshot from moments earlier.
    const entitlement = await getEntitlement(input.accountId);
    const budget = new LlmFixBudget(llmFixCeilingUsd(entitlement.spentUsd.llm_fix, entitlement.tier), model);
    const client = new AnthropicLlmFixClient(model);

    eligibleForLlm = rankByRiskReductionPerEffort(findings, { sort: "risk" })
      .filter((f) => LLM_FIXABLE_CHECK_IDS.has(f.checkId))
      // Bounded by whichever is smaller: the usual per-PR wall-clock/spend
      // cap, or however many fixes are actually left in the account's
      // monthly allowance — attempting more than that would spend real LLM
      // budget on fixes that can't be billed/counted once the quota runs
      // out mid-PR.
      .slice(0, Math.min(MAX_LLM_FINDINGS_PER_PR, entitlement.remaining.llm_fix));

    if (eligibleForLlm.length > 0) {
      const llmResult = await computeLlmFixesForPR(eligibleForLlm, repo, client, budget);
      llmFixResults = llmResult.fixResults;
      llmChangedFiles = llmResult.changedFiles;

      // Per-finding outcome, not just the aggregate — an empty changedFiles
      // result on its own doesn't say whether the model declined every
      // finding and why, or something else went wrong. logWarn (not
      // logError) since a finding being skipped is an expected, non-fatal
      // outcome — declining is by design.
      for (let i = 0; i < eligibleForLlm.length; i++) {
        const finding = eligibleForLlm[i];
        const fixResult = llmFixResults[i];
        logWarn(
          "lib/computeFixPR",
          `llm fix ${fixResult.applied ? "applied" : "skipped"} for ${finding.checkId} at ${finding.locator?.file ?? "(no locator)"}`,
          fixResult.applied ? undefined : fixResult.reason,
        );
      }
    }

    // Separate from the single-file-rewrite allowlist above: this fix picks
    // its own target ecosystem from the WHOLE finding list (not gated by
    // LLM_FIXABLE_CHECK_IDS/locator.file — functional.missing-test-coverage
    // has neither), and actually installs real dependencies and runs the
    // generated test before trusting it — unlike every other LLM fix here,
    // "the model said it's fine" isn't good enough for a test file. Shares
    // this same budget rather than getting its own.
    const testFix = await writeTestSuiteFix(findings, repo, client, budget);
    if (testFix.fixResult.findingId) {
      llmFixResults.push(testFix.fixResult);
      llmChangedFiles.push(...testFix.changedFiles);
      logWarn(
        "lib/computeFixPR",
        `llm test-writing fix ${testFix.fixResult.applied ? "applied" : "skipped"}`,
        testFix.fixResult.applied ? undefined : testFix.fixResult.reason,
      );
    }

    // Separate again from both the checks above: targets
    // functional.coverage-report-analysis findings, which (unlike
    // functional.missing-test-coverage) already name a specific file — see
    // writeCoverageTestFixes's own comment for why this shares the batch's
    // budget but runs its own install+test-run cycle.
    const coverageTestFix = await writeCoverageTestFixes(findings, repo, client, budget);
    if (coverageTestFix.fixResults.length > 0) {
      llmFixResults.push(...coverageTestFix.fixResults);
      llmChangedFiles.push(...coverageTestFix.changedFiles);
      logWarn(
        "lib/computeFixPR",
        `llm coverage test-writing: ${coverageTestFix.fixResults.filter((r) => r.applied).length}/${coverageTestFix.fixResults.length} applied`,
      );
    }

    if (eligibleForLlm.length === 0 && !testFix.fixResult.findingId && coverageTestFix.fixResults.length === 0) {
      llmFixesSkippedReason = "No AI-fixable findings for this repo right now.";
    } else if (llmChangedFiles.length === 0) {
      llmFixesSkippedReason = "No AI fixes could be safely generated for this repo's findings right now.";
    } else {
      // One usage_events row per fix actually APPLIED, each with its own
      // cost — not one row per PR with the PR's total spend. This is what
      // "AI fixes remaining" (entitlements.ts) actually counts, so it has
      // to track the real unit of value delivered (a fix), not however
      // findings happened to get batched into one PR. A declined/skipped
      // attempt's cost is real spend too, but isn't billed against the
      // account's quota — see costUsd's own comment on FixResult.
      for (const result of llmFixResults) {
        if (result.applied && result.costUsd !== undefined) {
          await recordUsage(input.accountId, "llm_fix", result.costUsd);
        }
      }
    }
    logWarn("lib/computeFixPR", `llm fix budget spent this request`, `$${budget.totalSpent.toFixed(4)}`);
  }

  // Merge onto the deterministic set by path rather than concatenating — the
  // two check-id sets are disjoint today (see llmFixAllowlist.ts), but this
  // keeps a future overlap composing instead of one silently clobbering the
  // other, same contract computeFixesForPR.ts already relies on internally.
  const allChangedFiles: FixedFile[] = [...deterministicChangedFiles];
  for (const f of llmChangedFiles) setChangedFile(allChangedFiles, f.path, f.newContent);

  // A fix that changes package.json's dependency ranges or "overrides"
  // (dependency-CVE fixes always do) leaves package-lock.json stale unless
  // it's regenerated to match — found live: `npm ci`, which both GitHub
  // Actions CI and Vercel's build use, hard-fails on a mismatched lockfile,
  // breaking every check and the preview deploy on the PR. If regeneration
  // itself fails (npm unavailable, network error, real resolution conflict)
  // this doesn't block the PR — it still opens with the working fixes, just
  // with an explicit warning so the human reviewer knows to run
  // `npm install` before merging instead of hitting a silent CI failure.
  let lockfileWarning: string | undefined;
  const packageJsonChange = allChangedFiles.find((f) => f.path === "package.json");
  if (packageJsonChange) {
    const originalLockContent = await repo.readFile("package-lock.json");
    if (originalLockContent !== undefined) {
      const lockResult = await regenerateLockfile(packageJsonChange.newContent, originalLockContent);
      if (lockResult.packageLockContent) {
        setChangedFile(allChangedFiles, "package-lock.json", lockResult.packageLockContent);
      } else {
        // The raw failure (npm error output, sometimes several lines) goes
        // to the server log below, not the PR — a reviewer doesn't need
        // npm's own internals to act on this, just what to do about it.
        lockfileWarning =
          "⚠️ package.json changed but package-lock.json couldn't be regenerated automatically — run `npm install` locally and push the updated lockfile before merging, or CI/the preview deploy will fail on the mismatch.";
        logWarn("lib/computeFixPR", "lockfile regeneration failed", lockResult.error);
      }
    }
  }

  const questionWorthy = llmFixResults.filter((r) => r.declineNeedsHumanInput && r.reason && r.findingId);

  if (allChangedFiles.length === 0) {
    // Nothing safely fixable yet — but if the model raised real questions a
    // human could answer to unblock a fix, don't just drop them: open a
    // placeholder PR (empty commit, no diff — allowEmpty on
    // createFixPullRequest) so the questions have somewhere to live and get
    // answered through the normal reply-and-retry flow. If an answer later
    // unlocks a real fix, it lands here as a follow-up commit, same as any
    // other declined finding. Otherwise (nothing fixable AND nothing worth
    // asking about — e.g. every finding was a structural skip like "file
    // too large") there's genuinely nothing to surface, so no PR opens.
    if (questionWorthy.length === 0 || input.accountId === undefined) {
      return { opened: false, reused: false, filesChanged: [], llmFixesIncluded: false, llmFixesSkippedReason };
    }

    const { prUrl, number: prNumber } = await createFixPullRequest({
      token: input.token,
      owner: input.owner,
      repo: input.repoName,
      files: [],
      allowEmpty: true,
      title: `SlopStopper: ${questionWorthy.length} question${questionWorthy.length === 1 ? "" : "s"} about possible fixes`,
      body: [
        "Opened automatically by [SlopStopper](https://github.com/apps/stopslop-scanner) after a scan.",
        "",
        "No fix could be safely generated yet, but the model had specific questions that — once answered — may unblock one. See the comment(s) below and reply on GitHub; I'll retry and push a commit here if it works out.",
        "",
        "This PR has no changes yet.",
        ...buildFullFindingsSection(findings, input.owner, input.repoName, input.showUpgradeNudge ?? false).lines,
      ].join("\n"),
    });

    try {
      await postLlmFixQuestions({ token: input.token, owner: input.owner, repo: input.repoName, prNumber, accountId: input.accountId, llmFixResults });
    } catch (err) {
      logWarn("lib/computeFixPR", "failed to post AI-fix follow-up questions", err);
    }

    return { opened: true, reused: false, prUrl, filesChanged: [], llmFixesIncluded: false, llmFixesSkippedReason };
  }

  // Looked up by findingId against the full findings list rather than
  // zipped by index against eligibleForLlm — llmFixResults can now contain
  // an entry (the test-writing fix) that was never part of eligibleForLlm's
  // single-file-rewrite allowlist pass at all, so an index-based zip would
  // silently drop it from this summary.
  const llmFixSummaries = llmFixResults
    .filter((result) => result.applied === true && result.findingId !== undefined)
    .map((result) => ({ finding: findings.find((f) => f.id === result.findingId), result }))
    .filter((entry): entry is { finding: Finding; result: FixResult } => entry.finding !== undefined);

  const fixedFindings = [...fixableFindings, ...llmFixSummaries.map(({ finding }) => finding)];
  const addressedLabels = [...new Set(fixedFindings.map(addressedLabel))];
  const resolvedFindingIds = new Set(fixedFindings.map((f) => f.id));

  const { prUrl, number: prNumber } = await createFixPullRequest({
    token: input.token,
    owner: input.owner,
    repo: input.repoName,
    files: allChangedFiles,
    title: fixPrTitle(fixableFindings.length, llmFixSummaries.length),
    body: [
      "Opened automatically by [SlopStopper](https://github.com/apps/stopslop-scanner) after a scan.",
      "",
      "Addresses:",
      ...addressedLabels.map((label) => `- ${label}`),
      "",
      `Files changed: ${allChangedFiles.map((f) => `\`${f.path}\``).join(", ")}`,
      ...(lockfileWarning ? ["", lockfileWarning] : []),
      ...(llmFixSummaries.length > 0
        ? [
            "",
            "---",
            "",
            `**AI-generated fixes (${llmFixSummaries.length}) — review carefully, these were written by an LLM, not a template:**`,
            ...llmFixSummaries.map(({ finding, result }) => `- \`${result.files.join(", ")}\` — ${finding.remediation.summary}`),
          ]
        : []),
      ...buildFullFindingsSection(findings, input.owner, input.repoName, input.showUpgradeNudge ?? false, resolvedFindingIds).lines,
    ].join("\n"),
  });

  // Best-effort, doesn't affect the response below either way — the PR
  // itself already succeeded by this point. Only findings the model itself
  // declined (not a structural skip) get a question; see postLlmFixQuestions.ts.
  if (input.accountId !== undefined && llmFixResults.length > 0) {
    try {
      await postLlmFixQuestions({ token: input.token, owner: input.owner, repo: input.repoName, prNumber, accountId: input.accountId, llmFixResults });
    } catch (err) {
      logWarn("lib/computeFixPR", "failed to post AI-fix follow-up questions", err);
    }
  }

  return {
    opened: true,
    reused: false,
    prUrl,
    filesChanged: allChangedFiles.map((f) => f.path),
    llmFixesIncluded: llmChangedFiles.length > 0,
    llmFixesSkippedReason,
  };
}
