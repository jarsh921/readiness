import { describe, it, expect, vi, afterEach } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import type { RequestInterface } from "@octokit/types";
import { mintInstallationToken } from "./mintInstallationToken.js";

// A real (throwaway, generated fresh each test run, never persisted) RSA
// keypair — @octokit/auth-app signs a real RS256 JWT locally before ever
// making a network call, so a syntactically-plausible-but-fake key won't do.
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function fakeRequest(data: { token: string; expires_at: string }): RequestInterface {
  const fn = (async () => ({
    status: 201,
    url: "https://api.github.com/app/installations/123/access_tokens",
    headers: {},
    data: {
      token: data.token,
      expires_at: data.expires_at,
      permissions: {},
      repository_selection: "selected",
    },
  })) as unknown as RequestInterface;
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mintInstallationToken", () => {
  it("returns the token and expiry from the (mocked) installation access token response", async () => {
    const result = await mintInstallationToken({
      appId: "12345",
      privateKey,
      installationId: 987,
      request: fakeRequest({ token: "ghs_faketoken123", expires_at: "2026-01-01T00:00:00Z" }),
    });

    expect(result).toEqual({ token: "ghs_faketoken123", expiresAt: "2026-01-01T00:00:00Z" });
  });

  it("never makes a real network call when a request override is provided", async () => {
    let called = false;
    const request = (async (...args: unknown[]) => {
      called = true;
      return {
        status: 201,
        url: "https://api.github.com/app/installations/123/access_tokens",
        headers: {},
        data: { token: "ghs_x", expires_at: "2026-01-01T00:00:00Z", permissions: {}, repository_selection: "selected" },
      };
    }) as unknown as RequestInterface;

    await mintInstallationToken({ appId: "12345", privateKey, installationId: 987, request });
    expect(called).toBe(true);
  });

  // Regression test for a real bug found via production dogfooding:
  // @octokit/auth-app builds its internal state via
  // Object.assign(defaults, options, ...), which copies a key even when its
  // value is undefined — explicitly passing `request: undefined` (rather
  // than omitting the key) clobbered the library's own correctly-computed
  // default request function, producing a real production 500 ("request is
  // not a function" locally / minified to "c is not a function" on Vercel).
  // Every other test in this file always supplies a `request` override, so
  // none of them exercised the no-override path where this broke.
  it("falls back to @octokit/auth-app's own default request implementation when no override is given (does not throw 'request is not a function')", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ token: "ghs_default", expires_at: "2026-01-01T00:00:00Z", permissions: {}, repository_selection: "selected" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await mintInstallationToken({ appId: "12345", privateKey, installationId: 987 });
    expect(result).toEqual({ token: "ghs_default", expiresAt: "2026-01-01T00:00:00Z" });
    expect(fetchMock).toHaveBeenCalled();
  });
});
