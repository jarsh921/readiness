import { describe, it, expect, vi, afterEach } from "vitest";
import { findOpenFindingsIssue, FINDINGS_ISSUE_MARKER } from "./findOpenFindingsIssue.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("findOpenFindingsIssue", () => {
  it("sends the expected query params", async () => {
    let requestedUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requestedUrl = url;
        return jsonResponse([]);
      }),
    );

    await findOpenFindingsIssue({ token: "t", owner: "acme", repo: "widgets" });

    expect(requestedUrl).toBe("https://api.github.com/repos/acme/widgets/issues?state=open&sort=created&direction=desc&per_page=100");
  });

  it("returns undefined when there are no open issues at all", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([])));

    const result = await findOpenFindingsIssue({ token: "t", owner: "acme", repo: "widgets" });

    expect(result).toBeUndefined();
  });

  it("ignores an open issue with no marker in its body (a human-filed issue)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse([{ number: 3, html_url: "https://github.com/acme/widgets/issues/3", body: "please fix the login page" }]),
      ),
    );

    const result = await findOpenFindingsIssue({ token: "t", owner: "acme", repo: "widgets" });

    expect(result).toBeUndefined();
  });

  it("ignores an open PR even if its body happens to contain the marker text — pull_request presence rules it out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse([
          {
            number: 7,
            html_url: "https://github.com/acme/widgets/pull/7",
            body: `${FINDINGS_ISSUE_MARKER}\nsome PR body`,
            pull_request: { url: "https://api.github.com/repos/acme/widgets/pulls/7" },
          },
        ]),
      ),
    );

    const result = await findOpenFindingsIssue({ token: "t", owner: "acme", repo: "widgets" });

    expect(result).toBeUndefined();
  });

  it("returns the matching findings issue, newest first", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse([
          { number: 5, html_url: "https://github.com/acme/widgets/issues/5", body: `${FINDINGS_ISSUE_MARKER}\nnewest` },
          { number: 4, html_url: "https://github.com/acme/widgets/issues/4", body: `${FINDINGS_ISSUE_MARKER}\nolder` },
        ]),
      ),
    );

    const result = await findOpenFindingsIssue({ token: "t", owner: "acme", repo: "widgets" });

    expect(result).toEqual({ issueUrl: "https://github.com/acme/widgets/issues/5", number: 5, body: `${FINDINGS_ISSUE_MARKER}\nnewest` });
  });
});
