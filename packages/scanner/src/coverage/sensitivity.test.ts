import { describe, it, expect } from "vitest";
import { classifyFileSensitivity } from "./sensitivity.js";

describe("classifyFileSensitivity", () => {
  it("flags an auth-path file with no content given", () => {
    const result = classifyFileSensitivity("src/auth/login.ts");
    expect(result.sensitive).toBe(true);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("flags a webhook path plus a stripe content marker with two reasons", () => {
    const result = classifyFileSensitivity(
      "src/webhooks/stripeWebhook.ts",
      "import Stripe from 'stripe';\nconst event = stripe.webhooks.constructEvent(body, sig, secret);",
    );
    expect(result.sensitive).toBe(true);
    expect(result.reasons).toContain("path suggests a webhook handler");
    expect(result.reasons).toContain("references Stripe");
    expect(result.reasons).toContain("verifies a webhook signature (constructEvent)");
  });

  it("does not flag an ordinary file", () => {
    const result = classifyFileSensitivity("src/components/Button.tsx", "export function Button() { return null; }");
    expect(result.sensitive).toBe(false);
    expect(result.reasons).toEqual([]);
  });

  it("normalizes backslash paths before matching", () => {
    const result = classifyFileSensitivity("src\\admin\\panel.ts");
    expect(result.sensitive).toBe(true);
  });

  it("flags via content marker alone on an otherwise unremarkable path", () => {
    const result = classifyFileSensitivity("src/utils/helpers.ts", "import bcrypt from 'bcrypt';");
    expect(result.sensitive).toBe(true);
    expect(result.reasons).toEqual(["imports bcrypt"]);
  });
});
