import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { GITHUB_INSTALL_COOKIE_NAME, serializeGithubInstall } from "../../../../lib/githubInstallCookie";

const mintInstallationTokenMock = vi.fn();
const githubApiRequestMock = vi.fn();
class GitHubPullRequestError extends Error {}
vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return { ...actual, mintInstallationToken: mintInstallationTokenMock, githubApiRequest: githubApiRequestMock, GitHubPullRequestError };
});

const createDismissalMock = vi.fn();
const removeDismissalMock = vi.fn();
vi.mock("../../../../lib/dismissedFindings.js", () => ({ createDismissal: createDismissalMock, removeDismissal: removeDismissalMock }));

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-cookie-signing-secret-do-not-use-in-production";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = "fake-key-not-used-since-mintInstallationToken-is-mocked";
});

const { POST, DELETE } = await import("./route.js");

function connectedRequest(body: unknown): NextRequest {
  const cookie = serializeGithubInstall({ installationId: 42, verifiedAt: Date.now() });
  return new NextRequest("https://example.com/api/github/findings/dismiss", {
    method: "POST",
    headers: { cookie: `${GITHUB_INSTALL_COOKIE_NAME}=${cookie}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST/DELETE /api/github/findings/dismiss", () => {
  beforeEach(() => {
    mintInstallationTokenMock.mockReset().mockResolvedValue({ token: "ghs_test", expiresAt: "later" });
    githubApiRequestMock.mockReset().mockResolvedValue({ full_name: "acme/widgets" });
    createDismissalMock.mockReset().mockResolvedValue(undefined);
    removeDismissalMock.mockReset().mockResolvedValue(undefined);
  });

  it("rejects when GitHub isn't connected", async () => {
    const request = new NextRequest("https://example.com/api/github/findings/dismiss", {
      method: "POST",
      body: JSON.stringify({ owner: "acme", repo: "widgets", findingId: "x:1" }),
    });
    const response = await POST(request);
    expect(response.status).toBe(400);
    expect(createDismissalMock).not.toHaveBeenCalled();
  });

  it("rejects a body missing owner/repo/findingId", async () => {
    const response = await POST(connectedRequest({ owner: "acme" }));
    expect(response.status).toBe(400);
    expect(createDismissalMock).not.toHaveBeenCalled();
  });

  it("verifies repo access via a real GitHub API call before persisting a dismissal", async () => {
    const response = await POST(connectedRequest({ owner: "acme", repo: "widgets", findingId: "security.x:1" }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(githubApiRequestMock).toHaveBeenCalledWith("ghs_test", "/repos/acme/widgets");
    expect(createDismissalMock).toHaveBeenCalledWith("acme", "widgets", "security.x:1");
  });

  it("rejects with 403 when the installation doesn't actually have access to that repo", async () => {
    githubApiRequestMock.mockRejectedValue(new GitHubPullRequestError("GitHub API GET /repos/acme/widgets failed (status 404)"));

    const response = await POST(connectedRequest({ owner: "acme", repo: "widgets", findingId: "security.x:1" }));

    expect(response.status).toBe(403);
    expect(createDismissalMock).not.toHaveBeenCalled();
  });

  it("undoes a dismissal via DELETE", async () => {
    const response = await DELETE(connectedRequest({ owner: "acme", repo: "widgets", findingId: "security.x:1" }));

    expect(response.status).toBe(200);
    expect(removeDismissalMock).toHaveBeenCalledWith("acme", "widgets", "security.x:1");
    expect(createDismissalMock).not.toHaveBeenCalled();
  });
});
