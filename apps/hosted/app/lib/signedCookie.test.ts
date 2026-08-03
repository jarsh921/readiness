import { describe, expect, it, beforeAll } from "vitest";
import { serializeSigned, parseSigned } from "./signedCookie.js";

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-secret-do-not-use-in-production";
});

interface Widget {
  id: number;
  label: string;
}

function isWidget(value: unknown): value is Widget {
  return typeof value === "object" && value !== null && typeof (value as Widget).id === "number" && typeof (value as Widget).label === "string";
}

describe("signedCookie", () => {
  it("round-trips an arbitrary JSON-serializable value", () => {
    const widget: Widget = { id: 42, label: "gizmo" };
    const cookie = serializeSigned(widget);
    expect(parseSigned(cookie, isWidget)).toEqual(widget);
  });

  it("returns undefined for a missing cookie", () => {
    expect(parseSigned(undefined, isWidget)).toBeUndefined();
  });

  it("returns undefined for a malformed cookie (no signature segment)", () => {
    expect(parseSigned("not-a-valid-cookie", isWidget)).toBeUndefined();
  });

  it("returns undefined when the signature is tampered with", () => {
    const cookie = serializeSigned({ id: 1, label: "x" });
    const [payload, signature] = cookie.split(".");
    const tampered = `${payload}.${signature.slice(0, -1)}${signature.at(-1) === "a" ? "b" : "a"}`;
    expect(parseSigned(tampered, isWidget)).toBeUndefined();
  });

  it("returns undefined when the payload is tampered with", () => {
    const cookie = serializeSigned({ id: 1, label: "x" });
    const [, signature] = cookie.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ id: 999, label: "forged" }), "utf-8").toString("base64url");
    expect(parseSigned(`${forgedPayload}.${signature}`, isWidget)).toBeUndefined();
  });

  it("returns undefined when the payload doesn't match the type guard, even with a valid signature", () => {
    const cookie = serializeSigned({ id: "not-a-number", label: "x" });
    expect(parseSigned(cookie, isWidget)).toBeUndefined();
  });
});
