import { describe, expect, it, beforeAll, vi, beforeEach } from "vitest";

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-secret-do-not-use-in-production";
});

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const { serializeSession, parseSession, getSessionAccount } = await import("./accounts.js");

describe("session cookie", () => {
  it("round-trips a signed session state", () => {
    const state = { accountId: 42, issuedAt: 1700000000000 };
    expect(parseSession(serializeSession(state))).toEqual(state);
  });

  it("returns undefined for a missing cookie", () => {
    expect(parseSession(undefined)).toBeUndefined();
  });

  it("returns undefined when the payload is tampered with (e.g. hand-editing accountId)", () => {
    const cookie = serializeSession({ accountId: 1, issuedAt: 1700000000000 });
    const [, signature] = cookie.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ accountId: 999999, issuedAt: 1700000000000 }), "utf-8").toString("base64url");
    expect(parseSession(`${forgedPayload}.${signature}`)).toBeUndefined();
  });
});

describe("getSessionAccount", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("returns undefined without touching the database when there's no cookie", async () => {
    const account = await getSessionAccount(undefined);
    expect(account).toBeUndefined();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("returns undefined without touching the database when the cookie is tampered with", async () => {
    const cookie = serializeSession({ accountId: 1, issuedAt: 1700000000000 });
    const account = await getSessionAccount(`${cookie}-corrupted`);
    expect(account).toBeUndefined();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("loads the real account row for a valid session cookie", async () => {
    queryMock.mockResolvedValueOnce([{ id: 42, github_user_id: 555, github_login: "octocat" }]);
    const cookie = serializeSession({ accountId: 42, issuedAt: 1700000000000 });

    const account = await getSessionAccount(cookie);

    expect(account).toEqual({ id: 42, githubUserId: 555, githubLogin: "octocat" });
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("SELECT id, github_user_id, github_login FROM accounts"), [42]);
  });

  it("returns undefined when the session references a deleted account", async () => {
    queryMock.mockResolvedValueOnce([]);
    const cookie = serializeSession({ accountId: 999, issuedAt: 1700000000000 });

    expect(await getSessionAccount(cookie)).toBeUndefined();
  });
});
