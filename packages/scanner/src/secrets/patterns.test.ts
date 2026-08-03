import { describe, it, expect } from "vitest";
import { scanForSecrets } from "./patterns.js";

describe("scanForSecrets — pre-existing patterns (regression)", () => {
  it("matches a Stripe live secret key", () => {
    const matches = scanForSecrets(`const key = "sk_live_${"a".repeat(20)}";`);
    expect(matches.some((m) => m.type === "stripe_live_secret_key")).toBe(true);
  });

  it("matches an AWS access key id", () => {
    const matches = scanForSecrets(`AKIA${"A".repeat(16)}`);
    expect(matches.some((m) => m.type === "aws_access_key_id")).toBe(true);
  });

  it("matches a Google API key", () => {
    const matches = scanForSecrets(`AIza${"A".repeat(35)}`);
    expect(matches.some((m) => m.type === "google_api_key")).toBe(true);
  });
});

describe("scanForSecrets — AI-provider keys", () => {
  it("matches an OpenAI project key as openai_project_api_key only", () => {
    const value = `sk-proj-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const types = matches.filter((m) => m.redacted.startsWith("sk-p")).map((m) => m.type);
    expect(types).toEqual(["openai_project_api_key"]);
  });

  it("matches an Anthropic key as anthropic_api_key only", () => {
    const value = `sk-ant-api03-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const types = matches.filter((m) => m.redacted.startsWith("sk-a")).map((m) => m.type);
    expect(types).toEqual(["anthropic_api_key"]);
  });

  it("matches a bare OpenAI key (no proj-/ant- prefix) as openai_api_key only", () => {
    const value = `sk-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const types = matches.filter((m) => m.redacted.startsWith("sk-")).map((m) => m.type);
    expect(types).toEqual(["openai_api_key"]);
  });

  it("does not double-count a single key value under two of the three AI-provider types", () => {
    const value = `sk-ant-api03-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const aiProviderTypes = new Set(["openai_project_api_key", "anthropic_api_key", "openai_api_key"]);
    const matchingTypes = matches.filter((m) => aiProviderTypes.has(m.type));
    expect(matchingTypes).toHaveLength(1);
  });

  it("does not match Google's existing google_api_key pattern for an OpenAI/Anthropic key (no duplicate coverage)", () => {
    const value = `sk-ant-api03-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    expect(matches.some((m) => m.type === "google_api_key")).toBe(false);
  });
});
