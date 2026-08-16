import { describe, it, expect, vi, afterEach } from "vitest";
import { createFindingsIssue } from "./createFindingsIssue.js";
import { GitHubPullRequestError } from "./githubApiRequest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("createFindingsIssue", () => {
  it("posts a single request to the issues endpoint and returns the real issue URL", async () => {
    let requestedUrl = "";
    let requestedBody: unknown;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      requestedUrl = url;
      requestedBody = init?.body ? JSON.parse(init.body as string) : undefined;
      return jsonResponse({ html_url: "https://github.com/acme/widgets/issues/9", number: 9 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await createFindingsIssue({
      token: "ghs_test",
      owner: "acme",
      repo: "widgets",
      title: "SlopStopper: 3 production-readiness findings",
      body: "some findings markdown",
    });

    expect(result).toEqual({ issueUrl: "https://github.com/acme/widgets/issues/9", number: 9 });
    expect(requestedUrl).toBe("https://api.github.com/repos/acme/widgets/issues");
    expect(requestedBody).toEqual({ title: "SlopStopper: 3 production-readiness findings", body: "some findings markdown" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws GitHubPullRequestError when the GitHub API call fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("forbidden", { status: 403 })),
    );

    await expect(createFindingsIssue({ token: "t", owner: "a", repo: "b", title: "x", body: "y" })).rejects.toThrow(GitHubPullRequestError);
  });
});
