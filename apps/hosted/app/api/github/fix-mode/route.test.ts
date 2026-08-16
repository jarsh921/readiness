import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { GITHUB_INSTALL_COOKIE_NAME, serializeGithubInstall } from "../../../lib/githubInstallCookie";

const mintInstallationTokenMock = vi.fn();
const githubApiRequestMock = vi.fn();
class GitHubPullRequestError extends Error {}
vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    mintInstallationToken: mintInstallationTokenMock,
    githubApiRequest: githubApiRequestMock,
    GitHubPullRequestError,
  };
});

const getFixModeMock = vi.fn();
const setFixModeMock = vi.fn();
vi.mock("../../../lib/repoFixModes.js", () => ({ getFixMode: getFixModeMock, setFixMode: setFixModeMock }));

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-cookie-signing-secret-do-not-use-in-production";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = "fake-key-not-used-since-mintInstallationToken-is-mocked";
});

const { GET, POST } = await import("./route.js");

const COOKIE = () => `${GITHUB_INSTALL_COOKIE_NAME}=${serializeGithubInstall({ installationId: 42, verifiedAt: Date.now() })}`;

function connectedGet(owner: string, repo: string): NextRequest {
  return new NextRequest(`https://example.com/api/github/fix-mode?owner=${owner}&repo=${repo}`, { headers: { cookie: COOKIE() } });
}

function connectedPost(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/github/fix-mode", {
    method: "POST",
    headers: { cookie: COOKIE(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("GET/POST /api/github/fix-mode", () => {
  beforeEach(() => {
    mintInstallationTokenMock.mockReset().mockResolvedValue({ token: "ghs_test", expiresAt: "later" });
    githubApiRequestMock.mockReset().mockResolvedValue({ full_name: "acme/widgets" });
    getFixModeMock.mockReset().mockResolvedValue("pr");
    setFixModeMock.mockReset().mockResolvedValue(undefined);
  });

  describe("GET", () => {
    it("rejects when GitHub isn't connected", async () => {
      const response = await GET(new NextRequest("https://example.com/api/github/fix-mode?owner=acme&repo=widgets"));
      expect(response.status).toBe(400);
    });

    it("rejects a request missing owner/repo", async () => {
      const response = await GET(new NextRequest("https://example.com/api/github/fix-mode?owner=acme", { headers: { cookie: COOKIE() } }));
      expect(response.status).toBe(400);
    });

    it("verifies repo access, then returns the saved mode", async () => {
      getFixModeMock.mockResolvedValue("issue");

      const response = await GET(connectedGet("acme", "widgets"));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(githubApiRequestMock).toHaveBeenCalledWith("ghs_test", "/repos/acme/widgets");
      expect(data.mode).toBe("issue");
    });

    it("returns 'pr' when no mode has been saved for the repo — matches the default gating behavior", async () => {
      const response = await GET(connectedGet("acme", "widgets"));
      const data = await response.json();
      expect(data.mode).toBe("pr");
    });

    it("rejects with 403 when the installation doesn't actually have access to that repo", async () => {
      githubApiRequestMock.mockRejectedValue(new GitHubPullRequestError("GitHub API GET /repos/acme/widgets failed (status 404)"));

      const response = await GET(connectedGet("acme", "widgets"));

      expect(response.status).toBe(403);
      expect(getFixModeMock).not.toHaveBeenCalled();
    });
  });

  describe("POST", () => {
    it("rejects when GitHub isn't connected", async () => {
      const response = await POST(new NextRequest("https://example.com/api/github/fix-mode", { method: "POST", body: "{}" }));
      expect(response.status).toBe(400);
      expect(setFixModeMock).not.toHaveBeenCalled();
    });

    it("rejects a body missing owner/repo", async () => {
      const response = await POST(connectedPost({ owner: "acme", mode: "issue" }));
      expect(response.status).toBe(400);
      expect(setFixModeMock).not.toHaveBeenCalled();
    });

    it("rejects a mode that isn't 'pr' or 'issue'", async () => {
      const response = await POST(connectedPost({ owner: "acme", repo: "widgets", mode: "delete-everything" }));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("'pr' or 'issue'");
      expect(mintInstallationTokenMock).not.toHaveBeenCalled();
      expect(setFixModeMock).not.toHaveBeenCalled();
    });

    it("verifies repo access via a real GitHub API call, then saves the mode", async () => {
      const response = await POST(connectedPost({ owner: "acme", repo: "widgets", mode: "issue" }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.ok).toBe(true);
      expect(githubApiRequestMock).toHaveBeenCalledWith("ghs_test", "/repos/acme/widgets");
      expect(setFixModeMock).toHaveBeenCalledWith("acme", "widgets", "issue");
    });

    it("rejects with 403 when the installation doesn't actually have access to that repo", async () => {
      githubApiRequestMock.mockRejectedValue(new GitHubPullRequestError("GitHub API GET /repos/acme/widgets failed (status 404)"));

      const response = await POST(connectedPost({ owner: "acme", repo: "widgets", mode: "issue" }));

      expect(response.status).toBe(403);
      expect(setFixModeMock).not.toHaveBeenCalled();
    });
  });
});
