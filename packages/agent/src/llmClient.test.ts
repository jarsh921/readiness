import { describe, it, expect } from "vitest";
import { AnthropicError, APIError, RateLimitError } from "@anthropic-ai/sdk";
import { isStructuredOutputParseError } from "./llmClient.js";

describe("isStructuredOutputParseError", () => {
  it("is true for the bare AnthropicError messages.parse() throws on a schema-validation failure", () => {
    expect(isStructuredOutputParseError(new AnthropicError("Failed to parse structured output: ..."))).toBe(true);
  });

  it("is false for a real API failure (auth, rate limit, connection) — those should still propagate, not be swallowed as inconclusive", () => {
    const rateLimited = new RateLimitError(429, { message: "rate limited" }, "rate limited", new Headers());
    expect(rateLimited).toBeInstanceOf(APIError);
    expect(isStructuredOutputParseError(rateLimited)).toBe(false);
  });

  it("is false for an unrelated error", () => {
    expect(isStructuredOutputParseError(new Error("boom"))).toBe(false);
    expect(isStructuredOutputParseError("not even an error")).toBe(false);
  });
});
