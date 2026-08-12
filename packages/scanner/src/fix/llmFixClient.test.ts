import { describe, it, expect, vi, beforeEach } from "vitest";
import type { RepoReader } from "@readiness/core";

const createMock = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn().mockImplementation(() => ({ messages: { create: createMock } })),
}));

const { AnthropicLlmFixClient } = await import("./llmFixClient.js");

function fakeRepo(files: Record<string, string> = {}): RepoReader {
  return {
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return Object.keys(files);
    },
  };
}

function baseInput(overrides: Partial<Parameters<InstanceType<typeof AnthropicLlmFixClient>["generateFix"]>[0]> = {}) {
  return {
    findingTitle: "N+1 query",
    findingDetail: "A per-item DB call runs inside a loop.",
    filePath: "src/api/list.ts",
    fileContent: "for (const id of ids) { await db.find(id); }",
    repo: fakeRepo(),
    ...overrides,
  };
}

describe("AnthropicLlmFixClient", () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  it("resolves immediately when the model calls propose_fix on the first turn", async () => {
    createMock.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed content" } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 100, output_tokens: 50 },
    });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const { result, usage } = await client.generateFix(baseInput());

    expect(result).toEqual({ applicable: true, reason: undefined, newContent: "fixed content" });
    expect(usage).toEqual({ inputTokens: 100, outputTokens: 50 });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0][0].tool_choice).toEqual({ type: "auto" });
  });

  it("executes a read_file call, feeds the content back, and sums usage across both rounds", async () => {
    createMock
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "read_file", input: { path: "package-lock.json" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 200, output_tokens: 20 },
      })
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t2", name: "propose_fix", input: { applicable: false, reason: "still can't tell which package", newContent: null } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 300, output_tokens: 40 },
      });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const repo = fakeRepo({ "package-lock.json": '{"lockfileVersion":3}' });
    const { result, usage } = await client.generateFix(baseInput({ repo }));

    expect(result).toEqual({ applicable: false, reason: "still can't tell which package", newContent: undefined });
    expect(usage).toEqual({ inputTokens: 500, outputTokens: 60 });
    expect(createMock).toHaveBeenCalledTimes(2);

    const secondCallMessages = createMock.mock.calls[1][0].messages;
    const toolResultMessage = secondCallMessages.at(-1);
    expect(toolResultMessage.role).toBe("user");
    expect(toolResultMessage.content[0]).toEqual({ type: "tool_result", tool_use_id: "t1", content: '{"lockfileVersion":3}' });
  });

  it("returns a 'not found' tool result for a read_file call on a nonexistent path, without throwing", async () => {
    createMock
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "read_file", input: { path: "missing.json" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 10 },
      })
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t2", name: "propose_fix", input: { applicable: false, reason: "no such file", newContent: null } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 10 },
      });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    await client.generateFix(baseInput({ repo: fakeRepo() }));

    const toolResultMessage = createMock.mock.calls[1][0].messages.at(-1);
    expect(toolResultMessage.content[0].content).toBe("missing.json not found in this repo.");
  });

  it("executes a list_files call against repo.glob and joins the matches", async () => {
    createMock
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "list_files", input: { pattern: "**/*.json" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 10 },
      })
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t2", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 10 },
      });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const repo = fakeRepo({ "package.json": "{}", "package-lock.json": "{}" });
    await client.generateFix(baseInput({ repo }));

    const toolResultMessage = createMock.mock.calls[1][0].messages.at(-1);
    expect(toolResultMessage.content[0].content).toBe("package.json\npackage-lock.json");
  });

  it("forces propose_fix once the tool-call round budget is spent", async () => {
    for (let i = 0; i < 4; i++) {
      createMock.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: `read-${i}`, name: "read_file", input: { path: `file-${i}.txt` } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 10, output_tokens: 5 },
      });
    }
    createMock.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "final", name: "propose_fix", input: { applicable: false, reason: "gave up", newContent: null } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const { result } = await client.generateFix(baseInput({ repo: fakeRepo() }));

    expect(result).toEqual({ applicable: false, reason: "gave up", newContent: undefined });
    expect(createMock).toHaveBeenCalledTimes(5);
    for (let i = 0; i < 4; i++) {
      expect(createMock.mock.calls[i][0].tool_choice).toEqual({ type: "auto" });
    }
    expect(createMock.mock.calls[4][0].tool_choice).toEqual({ type: "tool", name: "propose_fix" });
  });

  it("forces propose_fix early once cumulative cost would exceed the remaining per-PR budget, even under the round cap", async () => {
    createMock
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "read-0", name: "read_file", input: { path: "big.json" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100_000, output_tokens: 0 }, // $0.50 worth at opus-5 rates
      })
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "final", name: "propose_fix", input: { applicable: false, reason: "budget spent", newContent: null } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 10, output_tokens: 5 },
      });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const { result } = await client.generateFix(baseInput({ repo: fakeRepo({ "big.json": "{}" }), remainingBudgetUsd: 0.4 }));

    expect(result).toEqual({ applicable: false, reason: "budget spent", newContent: undefined });
    // Stopped after 2 calls, well short of the 4-round cap — the cost check
    // fired, not the round-count check.
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(createMock.mock.calls[0][0].tool_choice).toEqual({ type: "auto" });
    expect(createMock.mock.calls[1][0].tool_choice).toEqual({ type: "tool", name: "propose_fix" });
  });

  it("forces propose_fix on the very first round when there's no budget left at all (a prior finding already spent it)", async () => {
    createMock.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { applicable: false, reason: "no budget left", newContent: null } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    await client.generateFix(baseInput({ remainingBudgetUsd: 0 }));

    expect(createMock.mock.calls[0][0].tool_choice).toEqual({ type: "tool", name: "propose_fix" });
  });

  it("never forces propose_fix on cost grounds when remainingBudgetUsd is omitted", async () => {
    createMock
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "read-0", name: "read_file", input: { path: "big.json" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100_000_000, output_tokens: 0 }, // absurdly large — would blow any real budget
      })
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t2", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 10, output_tokens: 5 },
      });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    await client.generateFix(baseInput({ repo: fakeRepo({ "big.json": "{}" }) }));

    expect(createMock.mock.calls[1][0].tool_choice).toEqual({ type: "auto" });
  });

  it("treats stop_reason 'refusal' as no usable result", async () => {
    createMock.mockResolvedValueOnce({
      content: [],
      stop_reason: "refusal",
      usage: { input_tokens: 50, output_tokens: 0 },
    });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const { result, usage } = await client.generateFix(baseInput());

    expect(result).toBeUndefined();
    expect(usage).toEqual({ inputTokens: 50, outputTokens: 0 });
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("treats a plain-text response with no tool call as no usable result", async () => {
    createMock.mockResolvedValueOnce({
      content: [{ type: "text", text: "I'm not sure how to approach this." }],
      stop_reason: "end_turn",
      usage: { input_tokens: 50, output_tokens: 20 },
    });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const { result } = await client.generateFix(baseInput());

    expect(result).toBeUndefined();
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("treats a malformed propose_fix payload (missing applicable) as no usable result", async () => {
    createMock.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { reason: "oops", newContent: null } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 50, output_tokens: 20 },
    });

    const client = new AnthropicLlmFixClient("claude-opus-5");
    const { result } = await client.generateFix(baseInput());

    expect(result).toBeUndefined();
  });
});
