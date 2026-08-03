import { describe, expect, it, beforeAll } from "vitest";
import { parseTrialState, serializeSigned, remainingRuns, FREE_RUN_LIMIT } from "./trialCookie.js";

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-secret-do-not-use-in-production";
});

describe("trialCookie", () => {
  it("round-trips a signed state", () => {
    const state = { count: 1, firstSeen: 1700000000000 };
    const cookie = serializeSigned(state);
    expect(parseTrialState(cookie)).toEqual(state);
  });

  it("returns count:0 for a missing cookie", () => {
    expect(parseTrialState(undefined).count).toBe(0);
  });

  it("returns count:0 for an empty cookie", () => {
    expect(parseTrialState("").count).toBe(0);
  });

  it("returns count:0 for a malformed cookie (no signature segment)", () => {
    expect(parseTrialState("not-a-valid-cookie").count).toBe(0);
  });

  it("returns count:0 when the signature is tampered with", () => {
    const cookie = serializeSigned({ count: 1, firstSeen: 1700000000000 });
    const [payload, signature] = cookie.split(".");
    const tampered = `${payload}.${signature.slice(0, -1)}${signature.at(-1) === "a" ? "b" : "a"}`;
    expect(parseTrialState(tampered).count).toBe(0);
  });

  it("returns count:0 when the payload is tampered with (e.g. hand-editing the count up)", () => {
    const cookie = serializeSigned({ count: 1, firstSeen: 1700000000000 });
    const [payload, signature] = cookie.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ count: 999, firstSeen: 1700000000000 }), "utf-8").toString("base64url");
    expect(parseTrialState(`${forgedPayload}.${signature}`).count).toBe(0);
  });

  it("remainingRuns math", () => {
    expect(remainingRuns({ count: 0, firstSeen: 0 })).toBe(FREE_RUN_LIMIT);
    expect(remainingRuns({ count: 1, firstSeen: 0 })).toBe(2);
    expect(remainingRuns({ count: 2, firstSeen: 0 })).toBe(1);
    expect(remainingRuns({ count: 3, firstSeen: 0 })).toBe(0);
    expect(remainingRuns({ count: 4, firstSeen: 0 })).toBe(0);
  });
});
