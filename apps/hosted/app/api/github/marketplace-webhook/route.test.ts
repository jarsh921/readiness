import { createHmac } from "node:crypto";
import { describe, it, expect, beforeAll } from "vitest";

const SECRET = "test-marketplace-webhook-secret-do-not-use-in-production";

beforeAll(() => {
  process.env.GITHUB_MARKETPLACE_WEBHOOK_SECRET = SECRET;
});

const { POST } = await import("./route.js");

function sign(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
}

function request(payload: unknown, signature?: string): Request {
  const raw = JSON.stringify(payload);
  return new Request("https://example.com/api/github/marketplace-webhook", {
    method: "POST",
    headers: { "x-hub-signature-256": signature ?? sign(raw) },
    body: raw,
  });
}

describe("POST /api/github/marketplace-webhook", () => {
  it("accepts a correctly-signed purchase event and logs it", async () => {
    const response = await POST(
      request({
        action: "purchased",
        effective_date: "2026-08-15T00:00:00Z",
        marketplace_purchase: { account: { login: "acme", type: "Organization" }, plan: { name: "Free" } },
      }) as never,
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ ok: true });
  });

  it("rejects a request with an invalid signature", async () => {
    const response = await POST(request({ action: "purchased" }, "sha256=not-the-real-signature") as never);

    expect(response.status).toBe(400);
  });

  it("rejects a request with no signature header at all", async () => {
    const raw = JSON.stringify({ action: "purchased" });
    const req = new Request("https://example.com/api/github/marketplace-webhook", { method: "POST", body: raw });

    const response = await POST(req as never);
    expect(response.status).toBe(400);
  });

  it("rejects a correctly-signed but invalid JSON body", async () => {
    const raw = "not valid json";
    const req = new Request("https://example.com/api/github/marketplace-webhook", {
      method: "POST",
      headers: { "x-hub-signature-256": sign(raw) },
      body: raw,
    });

    const response = await POST(req as never);
    expect(response.status).toBe(400);
  });
});
