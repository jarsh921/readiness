import { describe, it, expect, vi, afterEach } from "vitest";
import { postCheckRun } from "./postCheckRun.js";
import { GitHubPullRequestError } from "./githubApiRequest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("postCheckRun", () => {
  it("posts a completed, neutral-conclusion check run and returns its URL", async () => {
    let capturedBody: unknown;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.github.com/repos/acme/widgets/check-runs");
      expect(init?.method).toBe("POST");
      capturedBody = JSON.parse(init!.body as string);
      return jsonResponse({ html_url: "https://github.com/acme/widgets/runs/999" });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await postCheckRun({
      token: "ghs_test",
      owner: "acme",
      repo: "widgets",
      headSha: "abc123",
      title: "Readiness: 74%",
      summary: "9 findings.",
      text: "full markdown body",
    });

    expect(result.checkRunUrl).toBe("https://github.com/acme/widgets/runs/999");
    expect(capturedBody).toEqual({
      name: "readiness scan",
      head_sha: "abc123",
      status: "completed",
      conclusion: "neutral",
      output: { title: "Readiness: 74%", summary: "9 findings.", text: "full markdown body" },
    });
  });

  it("never posts a failure conclusion — always neutral regardless of findings", async () => {
    let capturedBody: { conclusion?: string } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(init!.body as string);
        return jsonResponse({ html_url: "https://github.com/acme/widgets/runs/1" });
      }),
    );

    await postCheckRun({ token: "t", owner: "acme", repo: "widgets", headSha: "sha", title: "t", summary: "s" });

    expect(capturedBody.conclusion).toBe("neutral");
  });

  it("throws GitHubPullRequestError when the GitHub API call fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 })),
    );

    await expect(postCheckRun({ token: "t", owner: "a", repo: "b", headSha: "sha", title: "t", summary: "s" })).rejects.toThrow(
      GitHubPullRequestError,
    );
  });
});
