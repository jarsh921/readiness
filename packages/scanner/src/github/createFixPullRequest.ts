import { randomBytes } from "node:crypto";
import type { FixedFile } from "../fix/computeFixesForPR.js";

const API = "https://api.github.com";

export class GitHubPullRequestError extends Error {}

export interface CreateFixPullRequestOptions {
  token: string;
  owner: string;
  repo: string;
  files: FixedFile[];
  title: string;
  body: string;
}

export interface CreateFixPullRequestResult {
  prUrl: string;
  branchName: string;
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
  if (files.length === 0) {
    throw new GitHubPullRequestError("No changed files to commit.");
  }

  const repoInfo = await gh<{ default_branch: string }>(token, `/repos/${owner}/${repo}`);
  const defaultBranch = repoInfo.default_branch;

  const baseRef = await gh<{ object: { sha: string } }>(token, `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(defaultBranch)}`);
  const baseCommitSha = baseRef.object.sha;

  const baseCommit = await gh<{ tree: { sha: string } }>(token, `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`);
  const baseTreeSha = baseCommit.tree.sha;

  const blobs = await Promise.all(
    files.map(async (file) => {
      const blob = await gh<{ sha: string }>(token, `/repos/${owner}/${repo}/git/blobs`, {
        method: "POST",
        body: { content: file.newContent, encoding: "utf-8" },
      });
      return { path: file.path, sha: blob.sha };
    }),
  );

  const tree = await gh<{ sha: string }>(token, `/repos/${owner}/${repo}/git/trees`, {
    method: "POST",
    body: {
      base_tree: baseTreeSha,
      tree: blobs.map((b) => ({ path: b.path, mode: "100644", type: "blob", sha: b.sha })),
    },
  });

  const commit = await gh<{ sha: string }>(token, `/repos/${owner}/${repo}/git/commits`, {
    method: "POST",
    body: { message: opts.title, tree: tree.sha, parents: [baseCommitSha] },
  });

  const branchName = `readiness-fixes-${randomBytes(4).toString("hex")}`;
  await gh(token, `/repos/${owner}/${repo}/git/refs`, {
    method: "POST",
    body: { ref: `refs/heads/${branchName}`, sha: commit.sha },
  });

  const pr = await gh<{ html_url: string }>(token, `/repos/${owner}/${repo}/pulls`, {
    method: "POST",
    body: { title: opts.title, head: branchName, base: defaultBranch, body: opts.body },
  });

  return { prUrl: pr.html_url, branchName };
}

async function gh<T = unknown>(token: string, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
  } catch (err) {
    throw new GitHubPullRequestError(err instanceof Error ? `Couldn't reach GitHub: ${err.message}` : "Couldn't reach GitHub.");
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new GitHubPullRequestError(`GitHub API ${init?.method ?? "GET"} ${path} failed (status ${response.status}): ${detail.slice(0, 500)}`);
  }

  return (await response.json()) as T;
}
