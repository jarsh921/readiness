import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyGithubWebhookSignature } from "./githubWebhook.js";

const SECRET = "test-webhook-secret-do-not-use-in-production";

function sign(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

describe("verifyGithubWebhookSignature", () => {
  it("accepts a correctly signed body", () => {
    const body = JSON.stringify({ action: "opened" });
    expect(verifyGithubWebhookSignature(body, sign(body, SECRET), SECRET)).toBe(true);
  });

  it("rejects a body signed with the wrong secret", () => {
    const body = JSON.stringify({ action: "opened" });
    expect(verifyGithubWebhookSignature(body, sign(body, "wrong-secret"), SECRET)).toBe(false);
  });

  it("rejects a tampered body (signature no longer matches)", () => {
    const original = JSON.stringify({ action: "opened" });
    const signature = sign(original, SECRET);
    const tampered = JSON.stringify({ action: "closed" });
    expect(verifyGithubWebhookSignature(tampered, signature, SECRET)).toBe(false);
  });

  it("rejects a missing signature header", () => {
    expect(verifyGithubWebhookSignature("{}", null, SECRET)).toBe(false);
  });

  it("rejects a malformed signature header missing the sha256= prefix", () => {
    expect(verifyGithubWebhookSignature("{}", "deadbeef", SECRET)).toBe(false);
  });

  it("rejects when no secret is configured", () => {
    const body = "{}";
    expect(verifyGithubWebhookSignature(body, sign(body, SECRET), undefined)).toBe(false);
  });
});
