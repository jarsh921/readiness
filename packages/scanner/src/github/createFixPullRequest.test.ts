import { describe, it, expect, vi, afterEach } from "vitest";
import { createFixPullRequest, GitHubPullRequestError } from "./createFixPullRequest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("createFixPullRequest", () => {
  it("walks the full Git Data API sequence and returns the real PR URL", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ url, method, body });

      if (url.endsWith("/repos/acme/widgets")) return jsonResponse({ default_branch: "main" });
      if (url.endsWith("/git/ref/heads/main")) return jsonResponse({ object: { sha: "base-commit-sha" } });
      if (url.endsWith("/git/commits/base-commit-sha")) return jsonResponse({ tree: { sha: "base-tree-sha" } });
      if (url.endsWith("/git/blobs")) return jsonResponse({ sha: `blob-${(body as { content: string }).content.length}` });
      if (url.endsWith("/git/trees")) return jsonResponse({ sha: "new-tree-sha" });
      if (url.endsWith("/git/commits")) return jsonResponse({ sha: "new-commit-sha" });
      if (url.endsWith("/git/refs")) return jsonResponse({ ref: "refs/heads/x" });
      if (url.endsWith("/pulls")) return jsonResponse({ html_url: "https://github.com/acme/widgets/pull/42", number: 42 });

      throw new Error(`unexpected URL in test: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await createFixPullRequest({
      token: "ghs_test",
      owner: "acme",
      repo: "widgets",
      files: [
        { path: "next.config.js", newContent: "module.exports = {};" },
        { path: ".gitignore", newContent: ".env\n" },
      ],
      title: "readiness: apply 2 auto-fixes",
      body: "Opened automatically.",
    });

    expect(result.prUrl).toBe("https://github.com/acme/widgets/pull/42");
    expect(result.number).toBe(42);
    expect(result.branchName).toMatch(/^readiness-fixes-[0-9a-f]{8}$/);

    // Two blobs (one per file), then tree, commit, ref, pulls — plus the two GETs up front.
    const blobCalls = calls.filter((c) => c.url.endsWith("/git/blobs"));
    expect(blobCalls).toHaveLength(2);

    const treeCall = calls.find((c) => c.url.endsWith("/git/trees"))!;
    expect((treeCall.body as { base_tree: string }).base_tree).toBe("base-tree-sha");
    expect((treeCall.body as { tree: Array<{ path: string }> }).tree.map((t) => t.path)).toEqual(["next.config.js", ".gitignore"]);

    const refCall = calls.find((c) => c.url.endsWith("/git/refs"))!;
    expect((refCall.body as { ref: string }).ref).toBe(`refs/heads/${result.branchName}`);
    expect((refCall.body as { sha: string }).sha).toBe("new-commit-sha");

    const prCall = calls.find((c) => c.url.endsWith("/pulls"))!;
    expect(prCall.body).toEqual({ title: "readiness: apply 2 auto-fixes", head: result.branchName, base: "main", body: "Opened automatically." });
  });

  it("throws GitHubPullRequestError with no files to commit", async () => {
    await expect(createFixPullRequest({ token: "t", owner: "a", repo: "b", files: [], title: "x", body: "y" })).rejects.toThrow(GitHubPullRequestError);
  });

  it("allows an empty-diff PR when allowEmpty is set, reusing the base tree directly rather than calling the Trees API", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ url, method, body });

      if (url.endsWith("/repos/acme/widgets")) return jsonResponse({ default_branch: "main" });
      if (url.endsWith("/git/ref/heads/main")) return jsonResponse({ object: { sha: "base-commit-sha" } });
      if (url.endsWith("/git/commits/base-commit-sha")) return jsonResponse({ tree: { sha: "base-tree-sha" } });
      // Deliberately no /git/trees handler — GitHub's real Create a Tree
      // endpoint rejects an empty `tree` array with a 422, so the empty
      // path must never call it at all (see the source comment).
      if (url.endsWith("/git/commits")) return jsonResponse({ sha: "empty-commit-sha" });
      if (url.endsWith("/git/refs")) return jsonResponse({ ref: "refs/heads/x" });
      if (url.endsWith("/pulls")) return jsonResponse({ html_url: "https://github.com/acme/widgets/pull/7", number: 7 });

      throw new Error(`unexpected URL in test: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await createFixPullRequest({
      token: "ghs_test",
      owner: "acme",
      repo: "widgets",
      files: [],
      allowEmpty: true,
      title: "readiness: 2 questions about possible fixes",
      body: "No fix ready yet.",
    });

    expect(result.prUrl).toBe("https://github.com/acme/widgets/pull/7");
    expect(calls.filter((c) => c.url.endsWith("/git/blobs"))).toHaveLength(0);
    expect(calls.filter((c) => c.url.endsWith("/git/trees"))).toHaveLength(0);
    const commitCall = calls.find((c) => c.url.endsWith("/git/commits") && c.method === "POST")!;
    expect((commitCall.body as { tree: string }).tree).toBe("base-tree-sha");
  });

  it("throws GitHubPullRequestError when a GitHub API call fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 })),
    );

    await expect(
      createFixPullRequest({ token: "t", owner: "a", repo: "b", files: [{ path: "x.js", newContent: "x" }], title: "x", body: "y" }),
    ).rejects.toThrow(GitHubPullRequestError);
  });
});
