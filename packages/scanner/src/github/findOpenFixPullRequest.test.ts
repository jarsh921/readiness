import { describe, it, expect, vi, afterEach } from "vitest";
import { findOpenFixPullRequest } from "./findOpenFixPullRequest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("findOpenFixPullRequest", () => {
  it("sends the expected query params", async () => {
    let requestedUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requestedUrl = url;
        return jsonResponse([]);
      }),
    );

    await findOpenFixPullRequest({ token: "t", owner: "acme", repo: "widgets" });

    expect(requestedUrl).toBe("https://api.github.com/repos/acme/widgets/pulls?state=open&sort=created&direction=desc&per_page=100");
  });

  it("returns undefined when there are no open PRs at all", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([])));

    const result = await findOpenFixPullRequest({ token: "t", owner: "acme", repo: "widgets" });

    expect(result).toBeUndefined();
  });

  it("ignores open PRs that aren't from a readiness-fixes branch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse([
          { number: 3, html_url: "https://github.com/acme/widgets/pull/3", head: { ref: "some-other-branch" } },
          { number: 2, html_url: "https://github.com/acme/widgets/pull/2", head: { ref: "dependabot/npm/foo" } },
        ]),
      ),
    );

    const result = await findOpenFixPullRequest({ token: "t", owner: "acme", repo: "widgets" });

    expect(result).toBeUndefined();
  });

  it("returns the matching readiness-fixes PR, newest first", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse([
          { number: 5, html_url: "https://github.com/acme/widgets/pull/5", head: { ref: "readiness-fixes-newest" } },
          { number: 4, html_url: "https://github.com/acme/widgets/pull/4", head: { ref: "readiness-fixes-older" } },
        ]),
      ),
    );

    const result = await findOpenFixPullRequest({ token: "t", owner: "acme", repo: "widgets" });

    expect(result).toEqual({ prUrl: "https://github.com/acme/widgets/pull/5", number: 5 });
  });
});
