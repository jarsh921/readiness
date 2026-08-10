import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { PENDING_INSTALL_COOKIE_NAME, createPendingInstallCookieValue } from "../../../lib/githubInstallCookie";

const getOrCreateAccountMock = vi.fn();
vi.mock("../../../lib/accounts.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/accounts.js")>();
  return { ...actual, getOrCreateAccount: getOrCreateAccountMock };
});

beforeAll(() => {
  process.env.GITHUB_APP_CLIENT_ID = "client-id-test";
  process.env.GITHUB_APP_CLIENT_SECRET = "client-secret-test";
  process.env.COOKIE_SIGNING_SECRET = "test-cookie-signing-secret-do-not-use-in-production";
});

const { GET } = await import("./route.js");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** installations: the ids GET /user/installations should report for this user. */
function stubGithubFetch(installations: number[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "https://github.com/login/oauth/access_token") return jsonResponse({ access_token: "utok_test" });
      if (url === "https://api.github.com/user/installations") {
        return jsonResponse({ installations: installations.map((id) => ({ id })) });
      }
      if (url === "https://api.github.com/user") return jsonResponse({ id: 999, login: "octocat" });
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
}

function callbackRequest(query: string): NextRequest {
  return new NextRequest(`https://example.com/api/github/callback?${query}`, {
    headers: { cookie: `${PENDING_INSTALL_COOKIE_NAME}=${createPendingInstallCookieValue()}` },
  });
}

function connectErrorOf(response: Response): string | null {
  return new URL(response.headers.get("location")!).searchParams.get("connectError");
}

describe("GET /api/github/callback", () => {
  beforeEach(() => {
    getOrCreateAccountMock.mockReset().mockResolvedValue({ id: 7, githubUserId: 999, githubLogin: "octocat" });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("redirects with connectError=expired when the pending-install cookie is missing", async () => {
    const request = new NextRequest("https://example.com/api/github/callback?code=abc");
    const response = await GET(request);
    expect(connectErrorOf(response)).toBe("expired");
  });

  it("redirects with connectError=incomplete when code is missing", async () => {
    const request = callbackRequest("installation_id=1");
    const response = await GET(request);
    expect(connectErrorOf(response)).toBe("incomplete");
  });

  it("resolves the installation from /user/installations when installation_id is absent from the query (already-installed OAuth-only path)", async () => {
    stubGithubFetch([555]);
    const request = callbackRequest("code=abc");
    const response = await GET(request);

    expect(response.headers.get("location")).toContain("/?connected=1");
    const setCookies = response.headers.getSetCookie?.() ?? [];
    expect(setCookies.some((c) => c.startsWith("readiness.githubInstall="))).toBe(true);
  });

  it("still honors an explicit installation_id from a fresh /installations/new redirect, verified against /user/installations", async () => {
    stubGithubFetch([42, 555]);
    const request = callbackRequest("code=abc&installation_id=42");
    const response = await GET(request);
    expect(response.headers.get("location")).toContain("/?connected=1");
  });

  it("rejects a query-supplied installation_id the user doesn't actually own", async () => {
    stubGithubFetch([555]);
    const request = callbackRequest("code=abc&installation_id=999999");
    const response = await GET(request);
    expect(connectErrorOf(response)).toBe("not-yours");
  });

  it("redirects with connectError=no-installation when the user has no installations of this App", async () => {
    stubGithubFetch([]);
    const request = callbackRequest("code=abc");
    const response = await GET(request);
    expect(connectErrorOf(response)).toBe("no-installation");
  });

  it("redirects with connectError=ambiguous-installation when the user has this App on more than one account and didn't specify which", async () => {
    stubGithubFetch([1, 2]);
    const request = callbackRequest("code=abc");
    const response = await GET(request);
    expect(connectErrorOf(response)).toBe("ambiguous-installation");
  });
});
