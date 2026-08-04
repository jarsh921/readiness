const API = "https://api.github.com";

export class GitHubPullRequestError extends Error {}

/** Shared thin fetch wrapper for GitHub REST calls authenticated with an installation token. */
export async function githubApiRequest<T = unknown>(token: string, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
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
