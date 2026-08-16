import { githubApiRequest } from "./githubApiRequest.js";

/**
 * Hidden in the issue body, never the title — the title's finding count
 * changes scan to scan (see computeFindingsIssue.ts), so it can't be the
 * stable identifier the way createFixPullRequest.ts's branch-name prefix is
 * for PRs.
 */
export const FINDINGS_ISSUE_MARKER = "<!-- slopstopper-findings-issue -->";

export interface FindOpenFindingsIssueOptions {
  token: string;
  owner: string;
  repo: string;
}

export interface OpenFindingsIssue {
  issueUrl: string;
  number: number;
  body: string;
}

interface IssueListItem {
  number: number;
  html_url: string;
  body: string | null;
  /** Only ever present on a PR — GitHub's issues list endpoint returns both, since a PR *is* an issue as far as this API goes. */
  pull_request?: unknown;
}

/**
 * Looks for a still-open issue from a prior createFindingsIssue run, so a
 * repeat push reuses it (posting an update comment if the findings changed —
 * see computeFindingsIssue.ts) instead of opening a duplicate every time.
 * Returns the newest match, or undefined if none are open.
 */
export async function findOpenFindingsIssue(opts: FindOpenFindingsIssueOptions): Promise<OpenFindingsIssue | undefined> {
  const issues = await githubApiRequest<IssueListItem[]>(
    opts.token,
    `/repos/${opts.owner}/${opts.repo}/issues?state=open&sort=created&direction=desc&per_page=100`,
  );

  const match = issues.find((issue) => !issue.pull_request && issue.body?.includes(FINDINGS_ISSUE_MARKER));
  return match ? { issueUrl: match.html_url, number: match.number, body: match.body ?? "" } : undefined;
}
