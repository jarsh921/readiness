import { describe, expect, it, afterEach } from "vitest";
import { agentTestFlows } from "./agentTestFlows.js";

describe("agentTestFlows", () => {
  const originalKey = process.env.ANTHROPIC_API_KEY;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalKey;
  });

  it("returns a clear error result instead of throwing when ANTHROPIC_API_KEY is not set", async () => {
    delete process.env.ANTHROPIC_API_KEY;

    const result = await agentTestFlows({ repoPath: "/some/repo" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("ANTHROPIC_API_KEY is not set");
  });
});
