import type { FixedFile } from "../fix/computeFixesForPR.js";
import { githubApiRequest, GitHubPullRequestError } from "./githubApiRequest.js";

export interface AddCommitToFixPROptions {
  token: string;
  owner: string;
  repo: string;
  prNumber: number;
  files: FixedFile[];
  commitMessage: string;
}

export interface AddCommitToFixPRResult {
  commitSha: string;
}

/**
 * Pushes one atomic follow-up commit onto an already-open fix PR's branch —
 * the reply-triggered-retry counterpart to createFixPullRequest.ts, which
 * only ever creates a fresh branch. Same Git Data API sequence (blobs ->
 * tree -> commit), but reads the PR's current head instead of the default
 * branch, and PATCHes the existing ref instead of creating a new one.
 */
export async function addCommitToFixPR(opts: AddCommitToFixPROptions): Promise<AddCommitToFixPRResult> {
  const { token, owner, repo, files } = opts;
  if (files.length === 0) {
    throw new GitHubPullRequestError("No changed files to commit.");
  }

  const pr = await githubApiRequest<{ head: { ref: string; sha: string } }>(token, `/repos/${owner}/${repo}/pulls/${opts.prNumber}`);
  const branchName = pr.head.ref;
  const baseCommitSha = pr.head.sha;

  const baseCommit = await githubApiRequest<{ tree: { sha: string } }>(token, `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`);
  const baseTreeSha = baseCommit.tree.sha;

  const blobs = await Promise.all(
    files.map(async (file) => {
      const blob = await githubApiRequest<{ sha: string }>(token, `/repos/${owner}/${repo}/git/blobs`, {
        method: "POST",
        body: { content: file.newContent, encoding: "utf-8" },
      });
      return { path: file.path, sha: blob.sha };
    }),
  );

  const tree = await githubApiRequest<{ sha: string }>(token, `/repos/${owner}/${repo}/git/trees`, {
    method: "POST",
    body: {
      base_tree: baseTreeSha,
      tree: blobs.map((b) => ({ path: b.path, mode: "100644", type: "blob", sha: b.sha })),
    },
  });

  const commit = await githubApiRequest<{ sha: string }>(token, `/repos/${owner}/${repo}/git/commits`, {
    method: "POST",
    body: { message: opts.commitMessage, tree: tree.sha, parents: [baseCommitSha] },
  });

  await githubApiRequest(token, `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branchName)}`, {
    method: "PATCH",
    body: { sha: commit.sha },
  });

  return { commitSha: commit.sha };
}
