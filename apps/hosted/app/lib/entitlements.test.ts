import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const { getEntitlement, recordUsage, upsertSubscription, markSubscriptionCanceled, TIER_LIMITS } = await import("./entitlements.js");

describe("getEntitlement", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("treats a missing subscription row as free tier with free's limits", async () => {
    queryMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    const entitlement = await getEntitlement(1);

    expect(entitlement.tier).toBe("free");
    expect(entitlement.limits).toEqual(TIER_LIMITS.free);
    expect(entitlement.remaining).toEqual({ llm_fix: 0, agent_test: 0 });
  });

  it("treats a non-active subscription (e.g. canceled) as free tier even though the row still says pro", async () => {
    queryMock
      .mockResolvedValueOnce([{ tier: "pro", status: "canceled", current_period_start: null, current_period_end: null }])
      .mockResolvedValueOnce([]);

    const entitlement = await getEntitlement(1);

    expect(entitlement.tier).toBe("free");
  });

  it("computes remaining as limit minus used, floored at zero rather than going negative", async () => {
    queryMock
      .mockResolvedValueOnce([
        { tier: "pro", status: "active", current_period_start: "2026-01-01T00:00:00Z", current_period_end: "2026-02-01T00:00:00Z" },
      ])
      .mockResolvedValueOnce([{ kind: "llm_fix", count: "80", total_cost: "3.2000" }]); // more than pro's 60 limit

    const entitlement = await getEntitlement(1);

    expect(entitlement.tier).toBe("pro");
    expect(entitlement.used.llm_fix).toBe(80);
    expect(entitlement.remaining.llm_fix).toBe(0);
    // agent_test never appeared in the usage rows — stays at full limit, not zero.
    expect(entitlement.used.agent_test).toBe(0);
    expect(entitlement.remaining.agent_test).toBe(TIER_LIMITS.pro.agent_test);
  });

  it("sums cost_usd per kind into spentUsd, defaulting to 0 for a kind with no usage rows", async () => {
    queryMock
      .mockResolvedValueOnce([
        { tier: "pro", status: "active", current_period_start: "2026-01-01T00:00:00Z", current_period_end: "2026-02-01T00:00:00Z" },
      ])
      .mockResolvedValueOnce([{ kind: "llm_fix", count: "5", total_cost: "0.4300" }]);

    const entitlement = await getEntitlement(1);

    expect(entitlement.spentUsd.llm_fix).toBeCloseTo(0.43, 6);
    expect(entitlement.spentUsd.agent_test).toBe(0);
  });

  it("uses the real Stripe billing period when an active subscription exists", async () => {
    queryMock
      .mockResolvedValueOnce([
        { tier: "team", status: "active", current_period_start: "2026-03-05T00:00:00Z", current_period_end: "2026-04-05T00:00:00Z" },
      ])
      .mockResolvedValueOnce([]);

    const entitlement = await getEntitlement(1);

    expect(entitlement.periodStart.toISOString()).toBe("2026-03-05T00:00:00.000Z");
    expect(entitlement.periodEnd.toISOString()).toBe("2026-04-05T00:00:00.000Z");
  });

  it("falls back to the calendar month for a free account with no Stripe period to reference", async () => {
    queryMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    const entitlement = await getEntitlement(1);
    const now = new Date();

    expect(entitlement.periodStart.getUTCFullYear()).toBe(now.getUTCFullYear());
    expect(entitlement.periodStart.getUTCMonth()).toBe(now.getUTCMonth());
    expect(entitlement.periodStart.getUTCDate()).toBe(1);
  });
});

describe("recordUsage", () => {
  it("inserts one usage_events row with the given account, kind, and cost", async () => {
    queryMock.mockReset();
    queryMock.mockResolvedValueOnce([]);

    await recordUsage(1, "llm_fix", 0.17);

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO usage_events"), [1, "llm_fix", 0.17]);
  });
});

describe("upsertSubscription / markSubscriptionCanceled", () => {
  beforeEach(() => {
    queryMock.mockReset();
    queryMock.mockResolvedValue([]);
  });

  it("upserts on account_id with all Stripe fields", async () => {
    const periodStart = new Date("2026-01-01T00:00:00Z");
    const periodEnd = new Date("2026-02-01T00:00:00Z");

    await upsertSubscription(1, {
      stripeCustomerId: "cus_123",
      stripeSubscriptionId: "sub_123",
      tier: "pro",
      status: "active",
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    });

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT (account_id)"), [
      1,
      "cus_123",
      "sub_123",
      "pro",
      "active",
      periodStart.toISOString(),
      periodEnd.toISOString(),
    ]);
  });

  it("marks canceled by stripe_subscription_id, not account_id", async () => {
    await markSubscriptionCanceled("sub_123");

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("SET status = 'canceled'"), ["sub_123"]);
  });
});
