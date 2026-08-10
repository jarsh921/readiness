import { describe, it, expect, vi, afterEach } from "vitest";
import { addCommitToFixPR } from "./addCommitToFixPR.js";
import { GitHubPullRequestError } from "./githubApiRequest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("addCommitToFixPR", () => {
  it("reads the PR's current head, builds a commit on top of it, and PATCHes the branch ref", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ url, method, body });

      if (url === "https://api.github.com/repos/acme/widgets/pulls/7") {
        return jsonResponse({ head: { ref: "readiness-fixes-abcd1234", sha: "base-commit-sha" } });
      }
      if (url === "https://api.github.com/repos/acme/widgets/git/commits/base-commit-sha") {
        return jsonResponse({ tree: { sha: "base-tree-sha" } });
      }
      if (url === "https://api.github.com/repos/acme/widgets/git/blobs") {
        return jsonResponse({ sha: "new-blob-sha" });
      }
      if (url === "https://api.github.com/repos/acme/widgets/git/trees") {
        return jsonResponse({ sha: "new-tree-sha" });
      }
      if (url === "https://api.github.com/repos/acme/widgets/git/commits") {
        return jsonResponse({ sha: "new-commit-sha" });
      }
      if (url === "https://api.github.com/repos/acme/widgets/git/refs/heads/readiness-fixes-abcd1234") {
        return jsonResponse({ object: { sha: "new-commit-sha" } });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await addCommitToFixPR({
      token: "ghs_test",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      files: [{ path: "package.json", newContent: "{}" }],
      commitMessage: "readiness: address a follow-up question",
    });

    expect(result).toEqual({ commitSha: "new-commit-sha" });

    const treeCall = calls.find((c) => c.url.endsWith("/git/trees"));
    expect(treeCall?.body).toEqual({
      base_tree: "base-tree-sha",
      tree: [{ path: "package.json", mode: "100644", type: "blob", sha: "new-blob-sha" }],
    });

    const commitCall = calls.find((c) => c.url.endsWith("/git/commits") && c.method === "POST");
    expect(commitCall?.body).toEqual({ message: "readiness: address a follow-up question", tree: "new-tree-sha", parents: ["base-commit-sha"] });

    const refPatch = calls.find((c) => c.url.includes("/git/refs/heads/"));
    expect(refPatch?.method).toBe("PATCH");
    expect(refPatch?.body).toEqual({ sha: "new-commit-sha" });
  });

  it("throws GitHubPullRequestError with no files rather than making a no-op commit", async () => {
    await expect(
      addCommitToFixPR({ token: "t", owner: "a", repo: "b", prNumber: 1, files: [], commitMessage: "x" }),
    ).rejects.toThrow(GitHubPullRequestError);
  });

  it("throws GitHubPullRequestError when the GitHub API call fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 })),
    );

    await expect(
      addCommitToFixPR({ token: "t", owner: "a", repo: "b", prNumber: 1, files: [{ path: "x", newContent: "y" }], commitMessage: "m" }),
    ).rejects.toThrow(GitHubPullRequestError);
  });
});
