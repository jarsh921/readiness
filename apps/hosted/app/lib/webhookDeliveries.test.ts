import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const { claimWebhookDelivery } = await import("./webhookDeliveries.js");

describe("claimWebhookDelivery", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("returns true the first time a delivery id is claimed", async () => {
    queryMock.mockResolvedValueOnce([{ delivery_id: "abc-123" }]);

    expect(await claimWebhookDelivery("abc-123")).toBe(true);
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT DO NOTHING"), ["abc-123"]);
  });

  it("returns false when the same delivery id is claimed again", async () => {
    queryMock.mockResolvedValueOnce([]);

    expect(await claimWebhookDelivery("abc-123")).toBe(false);
  });
});
