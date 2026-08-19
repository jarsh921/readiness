import type { Check, CheckInput, Finding } from "@readiness/core";
import { loadCoverageReports } from "../../coverage/loadCoverageReport.js";
import { classifyFileSensitivity } from "../../coverage/sensitivity.js";

const MAX_INDIVIDUAL_FINDINGS = 10;
// Below this, a file counts as "zero coverage" rather than merely "low coverage" — the matrix below treats them differently.
const ZERO_COVERAGE_THRESHOLD = 0.01;
const LOW_COVERAGE_THRESHOLD = 30;

interface Candidate {
  repoRelPath: string;
  coveredPct: number;
  flagged: boolean;
  matchingFindingTitles: string[];
  sensitivityReasons: string[];
}

export const coverageReportAnalysisCheck: Check = {
  id: "functional.coverage-report-analysis",
  domain: "functional",
  title: "untested files with a correlating risk signal",
  description:
    "Ingests a coverage report the user already generated (npm/Istanbul, coverage.py, or JaCoCo) — never runs tests itself — and cross-references zero/low-coverage files against this scan's other findings and a path/content sensitivity heuristic. Only emits a finding when there's a compound signal beyond the raw percentage a user could already see by glancing at the report; returns [] whenever no report is found or nothing correlates.",
  requires: ["repo"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const reports = await loadCoverageReports(repo, input.ctx.passiveSignals.detectedEcosystems);
    if (reports.length === 0) return [];

    const repoFiles = await repo.glob(["**/*"]);
    const priorFindings = input.priorFindings ?? [];

    const matchedPaths = new Map<string, number>(); // repoRelPath -> lowest coveredPct seen
    let totalEntries = 0;
    let unmatchedEntries = 0;

    for (const report of reports) {
      for (const entry of report.perFile) {
        totalEntries++;
        const repoRelPath = findRepoPath(entry.rawPath, repoFiles);
        if (repoRelPath === undefined) {
          unmatchedEntries++;
          continue;
        }
        const existing = matchedPaths.get(repoRelPath);
        if (existing === undefined || entry.coveredPct < existing) {
          matchedPaths.set(repoRelPath, entry.coveredPct);
        }
      }
    }

    const candidates: Candidate[] = [];
    for (const [repoRelPath, coveredPct] of matchedPaths) {
      const matchingFindings = priorFindings.filter((f) => normalizeLocatorFile(f.locator?.file) === repoRelPath);
      const content = await repo.readFile(repoRelPath);
      const sensitivity = classifyFileSensitivity(repoRelPath, content);

      candidates.push({
        repoRelPath,
        coveredPct,
        flagged: matchingFindings.length > 0,
        matchingFindingTitles: matchingFindings.map((f) => f.title),
        sensitivityReasons: sensitivity.reasons,
      });
    }

    const scored = candidates
      .map((c) => buildFinding(c))
      .filter((f): f is ScoredFinding => f !== undefined);

    scored.sort((a, b) => {
      const byOther = b.otherFindingsCount - a.otherFindingsCount;
      if (byOther !== 0) return byOther;
      const bySensitivity = b.sensitivityCount - a.sensitivityCount;
      if (bySensitivity !== 0) return bySensitivity;
      return a.coveredPct - b.coveredPct;
    });

    const findings: Finding[] = scored.slice(0, MAX_INDIVIDUAL_FINDINGS).map((s) => s.finding);

    if (scored.length > MAX_INDIVIDUAL_FINDINGS) {
      findings.push(rollupFinding(scored.length - MAX_INDIVIDUAL_FINDINGS));
    }

    if (unmatchedEntries > 0) {
      findings.push(transparencyFinding(unmatchedEntries, totalEntries));
    }

    return findings;
  },
};

/** Trailing-segment equality, not exact-path equality — coverage-report file keys are frequently absolute paths from a different machine than the one currently scanning. */
export function pathsRefer(coveragePath: string, repoRelPath: string): boolean {
  const a = coveragePath.replace(/\\/g, "/");
  const b = repoRelPath.replace(/\\/g, "/");
  return a === b || a.endsWith("/" + b);
}

/** When multiple repo files satisfy trailing-segment equality, the longest (most specific) match wins — reduces accidental collisions between short paths. */
function findRepoPath(coveragePath: string, repoFiles: string[]): string | undefined {
  const candidates = repoFiles.filter((f) => pathsRefer(coveragePath, f));
  if (candidates.length === 0) return undefined;
  return candidates.reduce((longest, c) => (c.length > longest.length ? c : longest));
}

function normalizeLocatorFile(file: string | undefined): string | undefined {
  return file?.replace(/\\/g, "/");
}

interface ScoredFinding {
  finding: Finding;
  otherFindingsCount: number;
  sensitivityCount: number;
  coveredPct: number;
}

type Tier = "compound-risk" | "flagged-untested" | "sensitive-untested" | "compound-risk-partial";

function classifyTier(c: Candidate): { tier: Tier; severity: Finding["severity"]; confidence: number } | undefined {
  const sensitive = c.sensitivityReasons.length > 0;
  const isZeroCoverage = c.coveredPct < ZERO_COVERAGE_THRESHOLD;
  const isLowCoverage = c.coveredPct < LOW_COVERAGE_THRESHOLD;

  if (isZeroCoverage) {
    if (c.flagged && sensitive) return { tier: "compound-risk", severity: 10, confidence: 0.75 };
    if (c.flagged) return { tier: "flagged-untested", severity: 8, confidence: 0.6 };
    if (sensitive) return { tier: "sensitive-untested", severity: 6, confidence: 0.5 };
    return undefined;
  }
  if (isLowCoverage && c.flagged && sensitive) {
    return { tier: "compound-risk-partial", severity: 8, confidence: 0.65 };
  }
  return undefined;
}

function buildFinding(c: Candidate): ScoredFinding | undefined {
  const classification = classifyTier(c);
  if (!classification) return undefined;
  const { tier, severity, confidence } = classification;

  const finding: Finding = {
    id: `functional.coverage-report-analysis:${tier}:${c.repoRelPath}`,
    checkId: "functional.coverage-report-analysis",
    domain: "functional",
    title: titleFor(tier, c),
    detail: detailFor(tier, c),
    severity,
    confidence,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Add a test covering this file before shipping — it combines low/no coverage with a real correlating risk signal.",
      fixAvailable: false,
    },
    locator: { file: c.repoRelPath },
  };

  return {
    finding,
    otherFindingsCount: c.matchingFindingTitles.length,
    sensitivityCount: c.sensitivityReasons.length,
    coveredPct: c.coveredPct,
  };
}

function titleFor(tier: string, c: Candidate): string {
  const pctLabel = c.coveredPct < ZERO_COVERAGE_THRESHOLD ? "untested" : "barely-tested";
  switch (tier) {
    case "compound-risk":
    case "compound-risk-partial":
      return `${pctLabel} file also flagged by another check and matching a sensitivity signal`;
    case "flagged-untested":
      return `${pctLabel} file also flagged by another check`;
    case "sensitive-untested":
      return `${pctLabel} file matches a security/data-sensitivity signal`;
    default:
      return `${pctLabel} file`;
  }
}

function detailFor(tier: string, c: Candidate): string {
  const pct = Math.round(c.coveredPct * 10) / 10;
  const parts = [`${c.repoRelPath} has ${pct}% line coverage per the uploaded coverage report.`];

  if (c.matchingFindingTitles.length > 0) {
    parts.push(`This scan also flagged this same file: ${c.matchingFindingTitles.join("; ")}.`);
  }
  if (c.sensitivityReasons.length > 0) {
    parts.push(`Sensitivity signal: ${c.sensitivityReasons.join("; ")}.`);
  }
  if (tier === "compound-risk" || tier === "compound-risk-partial") {
    parts.push("A bug here is unlikely to be caught by manual testing alone — it's exactly the kind of file worth testing first.");
  }

  return parts.join(" ");
}

function rollupFinding(count: number): Finding {
  return {
    id: "functional.coverage-report-analysis:rollup",
    checkId: "functional.coverage-report-analysis",
    domain: "functional",
    title: `${count} more untested file(s) with a correlating risk signal`,
    detail: `Beyond the ${MAX_INDIVIDUAL_FINDINGS} individual findings above, ${count} more file(s) had low/zero coverage plus at least one correlating signal (another finding on the same file, or a security/data-sensitivity match). Not itemized individually to avoid an undifferentiated list — review the coverage report directly for the full set.`,
    severity: 4,
    confidence: 0.5,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Review the coverage report for the remaining flagged files.",
      fixAvailable: false,
    },
  };
}

function transparencyFinding(unmatchedEntries: number, totalEntries: number): Finding {
  return {
    id: "functional.coverage-report-analysis:unmatched-entries",
    checkId: "functional.coverage-report-analysis",
    domain: "functional",
    title: "some coverage-report entries couldn't be matched to a file in this scan",
    detail: `${unmatchedEntries} of ${totalEntries} coverage-report file entries couldn't be matched to a file this scan actually saw — often because the report was generated on a different machine with different absolute paths, or the file was excluded from this scan. Those entries weren't cross-referenced.`,
    severity: 2,
    confidence: 1,
    applicability: 1,
    remediationTier: "green",
    remediation: {
      summary: "Informational only — no action needed.",
      fixAvailable: false,
    },
  };
}
