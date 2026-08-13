import type { ScoredFinding } from "@readiness/core";
import { sql } from "./db";

export interface FindingsSummary {
  counts: { red: number; yellow: number; green: number };
  total: number;
  /** A handful of the highest-severity findings, enough to name specifics in a Check Run summary or a future trend view without refetching the full scan. */
  topFindings: Array<{ title: string; domain: string; severity: number }>;
}

export interface ScanRecord {
  id: number;
  owner: string;
  repo: string;
  commitSha: string;
  readinessScore: number;
  findingsSummary: FindingsSummary;
  /** The full ranked list this scan produced — undefined for rows written before this column existed. */
  findings?: ScoredFinding[];
  createdAt: Date;
}

// id is BIGSERIAL — comes back as a string from the Neon driver, same
// gotcha fixed in accounts.ts. readiness_score is a plain INTEGER (real
// number already); findings_summary/findings (JSONB) are auto-parsed by the driver.
interface ScanRow {
  id: string;
  owner: string;
  repo: string;
  commit_sha: string;
  readiness_score: number;
  findings_summary: FindingsSummary;
  findings: ScoredFinding[] | null;
  created_at: string;
}

function toScanRecord(row: ScanRow): ScanRecord {
  return {
    id: Number(row.id),
    owner: row.owner,
    repo: row.repo,
    commitSha: row.commit_sha,
    readinessScore: row.readiness_score,
    findingsSummary: row.findings_summary,
    findings: row.findings ?? undefined,
    createdAt: new Date(row.created_at),
  };
}

export async function recordScan(
  owner: string,
  repo: string,
  commitSha: string,
  readinessScore: number,
  findingsSummary: FindingsSummary,
  findings: ScoredFinding[],
): Promise<void> {
  await sql()(
    `INSERT INTO scans (owner, repo, commit_sha, readiness_score, findings_summary, findings) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
    [owner, repo, commitSha, readinessScore, JSON.stringify(findingsSummary), JSON.stringify(findings)],
  );
}

/** The most recent scan for this repo, if any — used both to compute what changed since last time for the Check Run summary, and as /report/[owner]/[repo]'s data source. */
export async function getPreviousScan(owner: string, repo: string): Promise<ScanRecord | undefined> {
  const rows = (await sql()(
    `SELECT id, owner, repo, commit_sha, readiness_score, findings_summary, findings, created_at
     FROM scans WHERE owner = $1 AND repo = $2 ORDER BY created_at DESC LIMIT 1`,
    [owner, repo],
  )) as ScanRow[];
  return rows[0] ? toScanRecord(rows[0]) : undefined;
}

/** All of an account's scans across every repo it owns, newest first — the account page's "Recent scans" section. Scoped by owner (GitHub login), not a real installation-to-account mapping — see scope note in the Phase 2/3 plan. */
export async function getScanHistory(owner: string, limit = 20): Promise<ScanRecord[]> {
  const rows = (await sql()(
    `SELECT id, owner, repo, commit_sha, readiness_score, findings_summary, created_at
     FROM scans WHERE owner = $1 ORDER BY created_at DESC LIMIT $2`,
    [owner, limit],
  )) as ScanRow[];
  return rows.map(toScanRecord);
}
