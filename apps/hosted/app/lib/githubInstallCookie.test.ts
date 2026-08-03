import { describe, expect, it, beforeAll } from "vitest";
import {
  serializeGithubInstall,
  parseGithubInstall,
  createPendingInstallCookieValue,
  isValidPendingInstallCookie,
} from "./githubInstallCookie.js";

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-secret-do-not-use-in-production";
});

describe("githubInstallCookie — verified install state", () => {
  it("round-trips a signed install state", () => {
    const state = { installationId: 12345, verifiedAt: 1700000000000 };
    const cookie = serializeGithubInstall(state);
    expect(parseGithubInstall(cookie)).toEqual(state);
  });

  it("returns undefined for a missing cookie", () => {
    expect(parseGithubInstall(undefined)).toBeUndefined();
  });

  it("returns undefined when the payload is tampered with (e.g. hand-editing the installationId)", () => {
    const cookie = serializeGithubInstall({ installationId: 111, verifiedAt: 1700000000000 });
    const [, signature] = cookie.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ installationId: 999999, verifiedAt: 1700000000000 }), "utf-8").toString("base64url");
    expect(parseGithubInstall(`${forgedPayload}.${signature}`)).toBeUndefined();
  });
});

describe("githubInstallCookie — pending install nonce", () => {
  it("a freshly created pending-install cookie is valid", () => {
    expect(isValidPendingInstallCookie(createPendingInstallCookieValue())).toBe(true);
  });

  it("a missing pending-install cookie is invalid", () => {
    expect(isValidPendingInstallCookie(undefined)).toBe(false);
  });

  it("a tampered pending-install cookie is invalid", () => {
    const cookie = createPendingInstallCookieValue();
    const [payload] = cookie.split(".");
    expect(isValidPendingInstallCookie(`${payload}.forged-signature`)).toBe(false);
  });
});
