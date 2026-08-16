import { githubApiRequest } from "./githubApiRequest.js";

export { GitHubPullRequestError } from "./githubApiRequest.js";

export interface CreateFindingsIssueOptions {
  token: string;
  owner: string;
  repo: string;
  title: string;
  body: string;
}

export interface CreateFindingsIssueResult {
  issueUrl: string;
  number: number;
}

/**
 * Opens a plain GitHub issue — no branch, no commit, no code changes at all.
 * The read-only alternative to createFixPullRequest.ts, for repos configured
 * to describe findings rather than open a fix PR for them.
 */
export async function createFindingsIssue(opts: CreateFindingsIssueOptions): Promise<CreateFindingsIssueResult> {
  const issue = await githubApiRequest<{ html_url: string; number: number }>(opts.token, `/repos/${opts.owner}/${opts.repo}/issues`, {
    method: "POST",
    body: { title: opts.title, body: opts.body },
  });
  return { issueUrl: issue.html_url, number: issue.number };
}
