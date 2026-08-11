import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { GITHUB_INSTALL_COOKIE_NAME, serializeGithubInstall } from "../../../lib/githubInstallCookie.js";

const mintInstallationTokenMock = vi.fn();
vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return { ...actual, mintInstallationToken: mintInstallationTokenMock };
});

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-cookie-signing-secret-do-not-use-in-production";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = "fake-key-not-used-since-mintInstallationToken-is-mocked";
});

const { GET } = await import("./route.js");

function connectedRequest(): NextRequest {
  const cookie = serializeGithubInstall({ installationId: 152313616, verifiedAt: Date.now() });
  return new NextRequest("https://example.com/api/github/repos", { headers: { cookie: `${GITHUB_INSTALL_COOKIE_NAME}=${cookie}` } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("GET /api/github/repos", () => {
  beforeEach(() => {
    mintInstallationTokenMock.mockReset().mockResolvedValue({ token: "ghs_test", expiresAt: "later" });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports connected:false with no installation cookie", async () => {
    const response = await GET(new NextRequest("https://example.com/api/github/repos"));
    const data = await response.json();
    expect(data).toEqual({ connected: false });
  });

  it("includes the installation id alongside the repo list — the client's only way to deep-link to GitHub's own add/remove-repos page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ repositories: [{ full_name: "acme/widgets", private: true, homepage: null }] })),
    );

    const response = await GET(connectedRequest());
    const data = await response.json();

    expect(data.connected).toBe(true);
    expect(data.installationId).toBe(152313616);
    expect(data.repos).toEqual([{ fullName: "acme/widgets", private: true }]);
  });

  it("passes through the repo's homepage field when GitHub has one set, for prefilling the live-URL field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ repositories: [{ full_name: "acme/widgets", private: true, homepage: "https://widgets.example.com" }] })),
    );

    const response = await GET(connectedRequest());
    const data = await response.json();

    expect(data.repos).toEqual([{ fullName: "acme/widgets", private: true, homepage: "https://widgets.example.com" }]);
  });

  it("still includes the installation id when the repo list comes back empty, so the 'add a repo' link still renders", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ repositories: [] })),
    );

    const response = await GET(connectedRequest());
    const data = await response.json();

    expect(data.repos).toEqual([]);
    expect(data.installationId).toBe(152313616);
  });

  it("still includes the installation id even when the repositories fetch itself fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 500 })),
    );

    const response = await GET(connectedRequest());
    const data = await response.json();

    expect(data.connected).toBe(true);
    expect(data.repos).toEqual([]);
    expect(data.installationId).toBe(152313616);
    expect(data.error).toBeTruthy();
  });
});
