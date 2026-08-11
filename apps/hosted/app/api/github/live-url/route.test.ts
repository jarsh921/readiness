import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { GITHUB_INSTALL_COOKIE_NAME, serializeGithubInstall } from "../../../lib/githubInstallCookie";

const mintInstallationTokenMock = vi.fn();
const githubApiRequestMock = vi.fn();
const checkUrlIsSafeToCrawlMock = vi.fn();
class GitHubPullRequestError extends Error {}
vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    mintInstallationToken: mintInstallationTokenMock,
    githubApiRequest: githubApiRequestMock,
    checkUrlIsSafeToCrawl: checkUrlIsSafeToCrawlMock,
    GitHubPullRequestError,
  };
});

const getLiveUrlMock = vi.fn();
const setLiveUrlMock = vi.fn();
const removeLiveUrlMock = vi.fn();
vi.mock("../../../lib/repoLiveUrls.js", () => ({ getLiveUrl: getLiveUrlMock, setLiveUrl: setLiveUrlMock, removeLiveUrl: removeLiveUrlMock }));

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-cookie-signing-secret-do-not-use-in-production";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = "fake-key-not-used-since-mintInstallationToken-is-mocked";
});

const { GET, POST, DELETE } = await import("./route.js");

const COOKIE = () => `${GITHUB_INSTALL_COOKIE_NAME}=${serializeGithubInstall({ installationId: 42, verifiedAt: Date.now() })}`;

function connectedGet(owner: string, repo: string): NextRequest {
  return new NextRequest(`https://example.com/api/github/live-url?owner=${owner}&repo=${repo}`, { headers: { cookie: COOKIE() } });
}

function connectedPost(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/github/live-url", {
    method: "POST",
    headers: { cookie: COOKIE(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function connectedDelete(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/github/live-url", {
    method: "DELETE",
    headers: { cookie: COOKIE(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("GET/POST/DELETE /api/github/live-url", () => {
  beforeEach(() => {
    mintInstallationTokenMock.mockReset().mockResolvedValue({ token: "ghs_test", expiresAt: "later" });
    githubApiRequestMock.mockReset().mockResolvedValue({ full_name: "acme/widgets" });
    checkUrlIsSafeToCrawlMock.mockReset().mockResolvedValue({ allowed: true });
    getLiveUrlMock.mockReset().mockResolvedValue(undefined);
    setLiveUrlMock.mockReset().mockResolvedValue(undefined);
    removeLiveUrlMock.mockReset().mockResolvedValue(undefined);
  });

  describe("GET", () => {
    it("rejects when GitHub isn't connected", async () => {
      const response = await GET(new NextRequest("https://example.com/api/github/live-url?owner=acme&repo=widgets"));
      expect(response.status).toBe(400);
    });

    it("rejects a request missing owner/repo", async () => {
      const response = await GET(new NextRequest("https://example.com/api/github/live-url?owner=acme", { headers: { cookie: COOKIE() } }));
      expect(response.status).toBe(400);
    });

    it("verifies repo access, then returns the saved URL (or null)", async () => {
      getLiveUrlMock.mockResolvedValue("https://widgets.example.com");

      const response = await GET(connectedGet("acme", "widgets"));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(githubApiRequestMock).toHaveBeenCalledWith("ghs_test", "/repos/acme/widgets");
      expect(data.liveUrl).toBe("https://widgets.example.com");
    });

    it("returns null when no URL is saved for the repo", async () => {
      const response = await GET(connectedGet("acme", "widgets"));
      const data = await response.json();
      expect(data.liveUrl).toBeNull();
    });

    it("rejects with 403 when the installation doesn't actually have access to that repo", async () => {
      githubApiRequestMock.mockRejectedValue(new GitHubPullRequestError("GitHub API GET /repos/acme/widgets failed (status 404)"));

      const response = await GET(connectedGet("acme", "widgets"));

      expect(response.status).toBe(403);
      expect(getLiveUrlMock).not.toHaveBeenCalled();
    });
  });

  describe("POST", () => {
    it("rejects when GitHub isn't connected", async () => {
      const response = await POST(new NextRequest("https://example.com/api/github/live-url", { method: "POST", body: "{}" }));
      expect(response.status).toBe(400);
      expect(setLiveUrlMock).not.toHaveBeenCalled();
    });

    it("rejects a body missing owner/repo/liveUrl", async () => {
      const response = await POST(connectedPost({ owner: "acme", repo: "widgets" }));
      expect(response.status).toBe(400);
      expect(setLiveUrlMock).not.toHaveBeenCalled();
    });

    it("rejects a URL the SSRF guard blocks, before ever checking repo access", async () => {
      checkUrlIsSafeToCrawlMock.mockResolvedValue({ allowed: false, reason: '"169.254.169.254" is a private/reserved address, not a public target' });

      const response = await POST(connectedPost({ owner: "acme", repo: "widgets", liveUrl: "http://169.254.169.254/" }));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("private/reserved address");
      expect(mintInstallationTokenMock).not.toHaveBeenCalled();
      expect(setLiveUrlMock).not.toHaveBeenCalled();
    });

    it("verifies repo access via a real GitHub API call, then saves the URL", async () => {
      const response = await POST(connectedPost({ owner: "acme", repo: "widgets", liveUrl: "https://widgets.example.com" }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.ok).toBe(true);
      expect(checkUrlIsSafeToCrawlMock).toHaveBeenCalledWith("https://widgets.example.com");
      expect(githubApiRequestMock).toHaveBeenCalledWith("ghs_test", "/repos/acme/widgets");
      expect(setLiveUrlMock).toHaveBeenCalledWith("acme", "widgets", "https://widgets.example.com");
    });

    it("rejects with 403 when the installation doesn't actually have access to that repo", async () => {
      githubApiRequestMock.mockRejectedValue(new GitHubPullRequestError("GitHub API GET /repos/acme/widgets failed (status 404)"));

      const response = await POST(connectedPost({ owner: "acme", repo: "widgets", liveUrl: "https://widgets.example.com" }));

      expect(response.status).toBe(403);
      expect(setLiveUrlMock).not.toHaveBeenCalled();
    });
  });

  describe("DELETE", () => {
    it("rejects a body missing owner/repo", async () => {
      const response = await DELETE(connectedDelete({ owner: "acme" }));
      expect(response.status).toBe(400);
      expect(removeLiveUrlMock).not.toHaveBeenCalled();
    });

    it("verifies repo access, then removes the saved URL", async () => {
      const response = await DELETE(connectedDelete({ owner: "acme", repo: "widgets" }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.ok).toBe(true);
      expect(githubApiRequestMock).toHaveBeenCalledWith("ghs_test", "/repos/acme/widgets");
      expect(removeLiveUrlMock).toHaveBeenCalledWith("acme", "widgets");
    });
  });
});
