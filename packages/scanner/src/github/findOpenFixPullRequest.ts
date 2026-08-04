import { githubApiRequest } from "./githubApiRequest.js";

const BRANCH_PREFIX = "readiness-fixes-";

export interface FindOpenFixPullRequestOptions {
  token: string;
  owner: string;
  repo: string;
}

export interface OpenFixPullRequest {
  prUrl: string;
  number: number;
}

interface PullRequestListItem {
  number: number;
  html_url: string;
  head: { ref: string };
}

/**
 * Looks for a still-open PR from a prior createFixPullRequest run (branch
 * name starts with "readiness-fixes-"), so a repeat "Open PR" click reuses
 * it instead of opening a duplicate. Returns the newest match, or undefined
 * if none are open.
 */
export async function findOpenFixPullRequest(opts: FindOpenFixPullRequestOptions): Promise<OpenFixPullRequest | undefined> {
  const pulls = await githubApiRequest<PullRequestListItem[]>(
    opts.token,
    `/repos/${opts.owner}/${opts.repo}/pulls?state=open&sort=created&direction=desc&per_page=100`,
  );

  const match = pulls.find((pr) => pr.head.ref.startsWith(BRANCH_PREFIX));
  return match ? { prUrl: match.html_url, number: match.number } : undefined;
}
