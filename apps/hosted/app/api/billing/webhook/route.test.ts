import { describe, it, expect, vi, beforeAll } from "vitest";
import Stripe from "stripe";

const upsertSubscriptionMock = vi.fn();
const markSubscriptionCanceledMock = vi.fn();
vi.mock("../../../lib/entitlements.js", () => ({
  upsertSubscription: upsertSubscriptionMock,
  markSubscriptionCanceled: markSubscriptionCanceledMock,
}));

beforeAll(() => {
  // Fake but well-formed — constructEvent only does local HMAC verification
  // and JSON parsing, no real network call, so no real Stripe credentials
  // are needed to test this route's own logic.
  process.env.STRIPE_SECRET_KEY = "sk_test_fake_key_for_local_signing_only";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_fake_secret";
  process.env.STRIPE_PRICE_ID_PRO = "price_pro_test";
  process.env.STRIPE_PRICE_ID_TEAM = "price_team_test";
});

const { POST } = await import("./route.js");

function signedRequest(raw: string): Request {
  const client = new Stripe(process.env.STRIPE_SECRET_KEY!);
  const header = client.webhooks.generateTestHeaderString({ payload: raw, secret: process.env.STRIPE_WEBHOOK_SECRET! });
  return new Request("https://example.com/api/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": header },
    body: raw,
  });
}

function subscriptionUpdatedPayload(priceId: string): string {
  return JSON.stringify({
    id: "evt_test",
    object: "event",
    type: "customer.subscription.updated",
    api_version: "2025-01-01",
    created: 1700000000,
    data: {
      object: {
        id: "sub_123",
        object: "subscription",
        customer: "cus_123",
        status: "active",
        // current_period_start/end live on the subscription item, not the
        // subscription itself, as of a newer Stripe API version.
        items: { object: "list", data: [{ price: { id: priceId }, current_period_start: 1700000000, current_period_end: 1702592000 }] },
        metadata: { accountId: "42" },
      },
    },
  });
}

describe("POST /api/billing/webhook", () => {
  it("rejects a request with no stripe-signature header", async () => {
    const request = new Request("https://example.com/api/billing/webhook", { method: "POST", body: "{}" });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    expect(response.status).toBe(400);
  });

  it("rejects a request with an invalid signature", async () => {
    const request = new Request("https://example.com/api/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1700000000,v1=not-a-real-signature" },
      body: "{}",
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    expect(response.status).toBe(400);
  });

  it("syncs an active subscription to the database on customer.subscription.updated", async () => {
    upsertSubscriptionMock.mockReset();
    const request = signedRequest(subscriptionUpdatedPayload("price_pro_test"));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);

    expect(response.status).toBe(200);
    expect(upsertSubscriptionMock).toHaveBeenCalledWith(42, {
      stripeCustomerId: "cus_123",
      stripeSubscriptionId: "sub_123",
      tier: "pro",
      status: "active",
      currentPeriodStart: new Date(1700000000 * 1000),
      currentPeriodEnd: new Date(1702592000 * 1000),
    });
  });

  it("skips syncing when the subscription's price doesn't map to a known tier", async () => {
    upsertSubscriptionMock.mockReset();
    const request = signedRequest(subscriptionUpdatedPayload("price_totally_unknown"));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);

    expect(response.status).toBe(200);
    expect(upsertSubscriptionMock).not.toHaveBeenCalled();
  });

  it("marks a subscription canceled on customer.subscription.deleted", async () => {
    markSubscriptionCanceledMock.mockReset();
    const raw = JSON.stringify({
      id: "evt_test2",
      object: "event",
      type: "customer.subscription.deleted",
      api_version: "2025-01-01",
      created: 1700000000,
      data: { object: { id: "sub_456", object: "subscription", customer: "cus_456" } },
    });
    const request = signedRequest(raw);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);

    expect(response.status).toBe(200);
    expect(markSubscriptionCanceledMock).toHaveBeenCalledWith("sub_456");
  });
});
