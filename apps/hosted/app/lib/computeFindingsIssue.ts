import type { Finding } from "@readiness/core";
import { createFindingsIssue, findOpenFindingsIssue, postIssueComment, FINDINGS_ISSUE_MARKER } from "@readiness/scanner";
import { buildFullFindingsSection, parseScanSummary } from "./computeFixPR";
import { logWarn } from "./log";

const UPDATED_RESULTS_MARKER = "🔄 Updated scan results";

export interface ComputeFindingsIssueInput {
  token: string;
  owner: string;
  repoName: string;
  /** Caller has already scanned and filtered dismissals — see computeFixPR.ts's own precomputed doc comment for why this stays the caller's job. */
  findings: Finding[];
}

export interface ComputeFindingsIssueResult {
  opened: boolean;
  reused: boolean;
  issueUrl?: string;
}

/**
 * The read-only counterpart to computeFixPR.ts: no fix computation, no LLM
 * calls, no entitlement/budget checks — just the same findings markdown
 * (buildFullFindingsSection) filed as a plain GitHub issue instead of a PR.
 * Reuses an already-open issue from a prior run (identified by
 * findOpenFindingsIssue's hidden body marker) rather than opening a
 * duplicate on every push, posting an update comment only when the
 * readiness score or finding count actually changed since last time — same
 * "don't spam every push" posture as computeFixPR.ts's own
 * postUpdatedResultsIfChanged.
 */
export async function computeFindingsIssue(input: ComputeFindingsIssueInput): Promise<ComputeFindingsIssueResult> {
  const { token, owner, repoName, findings } = input;

  // showUpgradeNudge: false — this path only ever runs for the same
  // already-gated accounts computeFixPR.ts's PR path does (see
  // attemptAutoFixPR in webhook/route.ts), so there's nothing to upsell.
  const section = buildFullFindingsSection(findings, owner, repoName, false);
  if (section.findingCount === 0) {
    return { opened: false, reused: false };
  }

  const existing = await findOpenFindingsIssue({ token, owner, repo: repoName });

  if (existing) {
    const baseline = parseScanSummary(existing.body);
    const unchanged = baseline && baseline.readinessScore === section.readinessScore && baseline.findingCount === section.findingCount;
    if (!unchanged) {
      try {
        await postIssueComment({
          token,
          owner,
          repo: repoName,
          prNumber: existing.number,
          body: [`${UPDATED_RESULTS_MARKER} — a scan since this issue opened found a different picture:`, "", ...section.lines].join("\n"),
        });
      } catch (err) {
        logWarn("lib/computeFindingsIssue", "failed to post updated scan results on existing issue", err);
      }
    }
    return { opened: false, reused: true, issueUrl: existing.issueUrl };
  }

  const { issueUrl } = await createFindingsIssue({
    token,
    owner,
    repo: repoName,
    title: `SlopStopper: ${section.findingCount} production-readiness finding${section.findingCount === 1 ? "" : "s"}`,
    body: [
      FINDINGS_ISSUE_MARKER,
      "Opened automatically by [SlopStopper](https://github.com/apps/stopslop-scanner) after a scan — read-only mode, no code changes or pull requests.",
      "",
      ...section.lines,
    ].join("\n"),
  });

  return { opened: true, reused: false, issueUrl };
}
