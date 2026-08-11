import { randomBytes } from "node:crypto";
import type { FixedFile } from "../fix/computeFixesForPR.js";
import { githubApiRequest, GitHubPullRequestError } from "./githubApiRequest.js";

export { GitHubPullRequestError } from "./githubApiRequest.js";

export interface CreateFixPullRequestOptions {
  token: string;
  owner: string;
  repo: string;
  files: FixedFile[];
  title: string;
  body: string;
  /**
   * Allows `files` to be empty, producing a commit whose tree is identical
   * to the base branch's — used when there's no fix ready yet but the model
   * raised questions worth surfacing on a PR anyway (see computeFixPR.ts),
   * so a later reply can still land a real commit on this same PR once
   * answered. Defaults to false so every other caller keeps the original
   * guardrail against accidentally opening a no-op PR.
   */
  allowEmpty?: boolean;
}

export interface CreateFixPullRequestResult {
  prUrl: string;
  branchName: string;
  number: number;
}

/**
 * Creates one atomic commit for all of `files` on a fresh branch off the
 * repo's default branch, and opens a PR from it — the Git Data API
 * (blobs -> tree -> commit -> ref), not the Contents API, since that's the
 * only way to land a multi-file change as a single commit. No detection of
 * a prior still-open PR from an earlier run — every call opens a new one,
 * a known v1 limitation.
 */
export async function createFixPullRequest(opts: CreateFixPullRequestOptions): Promise<CreateFixPullRequestResult> {
  const { token, owner, repo, files } = opts;
  if (files.length === 0 && !opts.allowEmpty) {
    throw new GitHubPullRequestError("No changed files to commit.");
  }

  const repoInfo = await githubApiRequest<{ default_branch: string }>(token, `/repos/${owner}/${repo}`);
  const defaultBranch = repoInfo.default_branch;

  const baseRef = await githubApiRequest<{ object: { sha: string } }>(token, `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(defaultBranch)}`);
  const baseCommitSha = baseRef.object.sha;

  const baseCommit = await githubApiRequest<{ tree: { sha: string } }>(token, `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`);
  const baseTreeSha = baseCommit.tree.sha;

  // GitHub's Create a Tree endpoint rejects an empty `tree` array outright
  // (422 "Invalid tree info") — found live trying to build an allowEmpty
  // commit — so the empty case skips the Trees API entirely and reuses the
  // base tree's own sha directly, rather than asking the API to build a
  // "new" tree identical to base.
  let treeSha = baseTreeSha;
  if (files.length > 0) {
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
    treeSha = tree.sha;
  }

  const commit = await githubApiRequest<{ sha: string }>(token, `/repos/${owner}/${repo}/git/commits`, {
    method: "POST",
    body: { message: opts.title, tree: treeSha, parents: [baseCommitSha] },
  });

  const branchName = `readiness-fixes-${randomBytes(4).toString("hex")}`;
  await githubApiRequest(token, `/repos/${owner}/${repo}/git/refs`, {
    method: "POST",
    body: { ref: `refs/heads/${branchName}`, sha: commit.sha },
  });

  const pr = await githubApiRequest<{ html_url: string; number: number }>(token, `/repos/${owner}/${repo}/pulls`, {
    method: "POST",
    body: { title: opts.title, head: branchName, base: defaultBranch, body: opts.body },
  });

  return { prUrl: pr.html_url, branchName, number: pr.number };
}
