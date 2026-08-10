import { describe, it, expect, vi, afterEach } from "vitest";
import { postIssueComment } from "./postIssueComment.js";
import { GitHubPullRequestError } from "./githubApiRequest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("postIssueComment", () => {
  it("posts a comment to the PR's issue-comments endpoint and returns its id/url", async () => {
    let capturedBody: unknown;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.github.com/repos/acme/widgets/issues/7/comments");
      expect(init?.method).toBe("POST");
      capturedBody = JSON.parse(init!.body as string);
      return jsonResponse({ id: 999, html_url: "https://github.com/acme/widgets/pull/7#issuecomment-999" });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await postIssueComment({ token: "ghs_test", owner: "acme", repo: "widgets", prNumber: 7, body: "a question" });

    expect(result).toEqual({ commentId: 999, commentUrl: "https://github.com/acme/widgets/pull/7#issuecomment-999" });
    expect(capturedBody).toEqual({ body: "a question" });
  });

  it("throws GitHubPullRequestError when the GitHub API call fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 })),
    );

    await expect(postIssueComment({ token: "t", owner: "a", repo: "b", prNumber: 1, body: "x" })).rejects.toThrow(GitHubPullRequestError);
  });
});
