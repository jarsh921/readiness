import { describe, expect, it } from "vitest";
import { hasValidBypassKey } from "./ownerBypass.js";

describe("hasValidBypassKey", () => {
  it("is true when the provided header exactly matches the configured secret", () => {
    expect(hasValidBypassKey("correct-secret", "correct-secret")).toBe(true);
  });

  it("is false when no secret is configured on this deployment", () => {
    expect(hasValidBypassKey("anything", undefined)).toBe(false);
  });

  it("is false when no header is provided", () => {
    expect(hasValidBypassKey(null, "correct-secret")).toBe(false);
  });

  it("is false for a wrong key of the same length", () => {
    expect(hasValidBypassKey("wrong-secret!!!", "correct-secret")).toBe(false);
  });

  it("is false for a wrong key of a different length, without throwing", () => {
    expect(hasValidBypassKey("short", "a-much-longer-secret")).toBe(false);
  });
});
