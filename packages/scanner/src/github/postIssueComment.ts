import { githubApiRequest } from "./githubApiRequest.js";

export interface PostIssueCommentOptions {
  token: string;
  owner: string;
  repo: string;
  prNumber: number;
  body: string;
}

export interface PostIssueCommentResult {
  commentId: number;
  commentUrl: string;
}

/**
 * Posts a plain issue-level comment on a PR (the Issues API — a PR *is* an
 * issue as far as comments go). Deliberately not a review comment: those can
 * only anchor to lines already in the PR's diff, and a declined finding's
 * file — by definition not touched by our fix — usually isn't.
 */
export async function postIssueComment(opts: PostIssueCommentOptions): Promise<PostIssueCommentResult> {
  const result = await githubApiRequest<{ id: number; html_url: string }>(opts.token, `/repos/${opts.owner}/${opts.repo}/issues/${opts.prNumber}/comments`, {
    method: "POST",
    body: { body: opts.body },
  });
  return { commentId: result.id, commentUrl: result.html_url };
}
