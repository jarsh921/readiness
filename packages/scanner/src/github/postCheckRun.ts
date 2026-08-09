import { githubApiRequest } from "./githubApiRequest.js";

export interface PostCheckRunOptions {
  token: string;
  owner: string;
  repo: string;
  headSha: string;
  title: string;
  summary: string;
  text?: string;
}

export interface PostCheckRunResult {
  checkRunUrl: string;
}

/**
 * Posts a completed Check Run in one call — a webhook-triggered scan
 * finishes well within a single request, so there's no need for the
 * separate "in_progress" step the Checks API supports for longer jobs.
 * Conclusion is always "neutral" (informational): a first rollout that
 * silently starts blocking merges would be disruptive. Stricter gating is a
 * reasonable later opt-in, not the default.
 */
export async function postCheckRun(opts: PostCheckRunOptions): Promise<PostCheckRunResult> {
  const result = await githubApiRequest<{ html_url: string }>(opts.token, `/repos/${opts.owner}/${opts.repo}/check-runs`, {
    method: "POST",
    body: {
      name: "readiness scan",
      head_sha: opts.headSha,
      status: "completed",
      conclusion: "neutral",
      output: { title: opts.title, summary: opts.summary, text: opts.text },
    },
  });
  return { checkRunUrl: result.html_url };
}
