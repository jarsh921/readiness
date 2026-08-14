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

  describe("proposeTestFile", () => {
    function baseTestInput(overrides: Partial<Parameters<InstanceType<typeof AnthropicLlmFixClient>["proposeTestFile"]>[0]> = {}) {
      return {
        findingTitle: "No automated tests found",
        findingDetail: "No test files matching common npm conventions were found in this repo.",
        ecosystem: "npm" as const,
        repo: fakeRepo(),
        ...overrides,
      };
    }

    it("resolves immediately when the model calls propose_test_file on the first turn", async () => {
      createMock.mockResolvedValueOnce({
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "propose_test_file",
            input: { applicable: true, reason: null, testFilePath: "src/api/list.test.ts", testFileContent: "test content" },
          },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      const { result, usage } = await client.proposeTestFile(baseTestInput());

      expect(result).toEqual({ applicable: true, reason: undefined, testFilePath: "src/api/list.test.ts", testFileContent: "test content" });
      expect(usage).toEqual({ inputTokens: 100, outputTokens: 50 });
      expect(createMock.mock.calls[0][0].tool_choice).toEqual({ type: "auto" });
      const toolNames = createMock.mock.calls[0][0].tools.map((t: { name: string }) => t.name);
      expect(toolNames).toEqual(["read_file", "list_files", "propose_test_file"]);
    });

    it("explores the repo via read_file before proposing a test file", async () => {
      createMock
        .mockResolvedValueOnce({
          content: [{ type: "tool_use", id: "t1", name: "read_file", input: { path: "src/api/list.ts" } }],
          stop_reason: "tool_use",
          usage: { input_tokens: 200, output_tokens: 20 },
        })
        .mockResolvedValueOnce({
          content: [
            {
              type: "tool_use",
              id: "t2",
              name: "propose_test_file",
              input: { applicable: true, reason: null, testFilePath: "src/api/list.test.ts", testFileContent: "test content" },
            },
          ],
          stop_reason: "tool_use",
          usage: { input_tokens: 300, output_tokens: 40 },
        });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      const repo = fakeRepo({ "src/api/list.ts": "export function list() {}" });
      const { result, usage } = await client.proposeTestFile(baseTestInput({ repo }));

      expect(result?.testFilePath).toBe("src/api/list.test.ts");
      expect(usage).toEqual({ inputTokens: 500, outputTokens: 60 });
    });

    it("declines with the model's own reason when no test framework is present", async () => {
      createMock.mockResolvedValueOnce({
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "propose_test_file",
            input: { applicable: false, reason: "no test framework (vitest/jest) is a declared dependency yet", testFilePath: null, testFileContent: null },
          },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 30 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      const { result } = await client.proposeTestFile(baseTestInput());

      expect(result).toEqual({
        applicable: false,
        reason: "no test framework (vitest/jest) is a declared dependency yet",
        testFilePath: undefined,
        testFileContent: undefined,
      });
    });

    it("forces propose_test_file once the round budget is spent, same as generateFix", async () => {
      for (let i = 0; i < 4; i++) {
        createMock.mockResolvedValueOnce({
          content: [{ type: "tool_use", id: `read-${i}`, name: "read_file", input: { path: `file-${i}.txt` } }],
          stop_reason: "tool_use",
          usage: { input_tokens: 10, output_tokens: 5 },
        });
      }
      createMock.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "final", name: "propose_test_file", input: { applicable: false, reason: "gave up", testFilePath: null, testFileContent: null } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 10, output_tokens: 5 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      const { result } = await client.proposeTestFile(baseTestInput());

      expect(result?.applicable).toBe(false);
      expect(createMock).toHaveBeenCalledTimes(5);
      expect(createMock.mock.calls[4][0].tool_choice).toEqual({ type: "tool", name: "propose_test_file" });
    });

    it("treats a malformed propose_test_file payload (missing applicable) as no usable result", async () => {
      createMock.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "propose_test_file", input: { reason: "oops", testFilePath: null, testFileContent: null } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 50, output_tokens: 20 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      const { result } = await client.proposeTestFile(baseTestInput());

      expect(result).toBeUndefined();
    });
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

  describe("locator-less findings (no filePath given upfront)", () => {
    function locatorLessInput(overrides: Partial<Parameters<InstanceType<typeof AnthropicLlmFixClient>["generateFix"]>[0]> = {}) {
      return {
        findingTitle: "Broken internal link",
        findingDetail: "A link to /reports returns a 404.",
        locatorUrl: "https://example.com/dashboard",
        locatorSelector: ".nav a",
        repo: fakeRepo({ "app/dashboard/page.tsx": 'export default function Page() { return <a href="/reports">Reports</a>; }' }),
        ...overrides,
      };
    }

    it("omits File:/fileContent from the prompt and includes the locator's url/selector instead", async () => {
      createMock.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed", filePath: "app/dashboard/page.tsx" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      await client.generateFix(locatorLessInput());

      const prompt = createMock.mock.calls[0][0].messages[0].content;
      expect(prompt).not.toContain("File:");
      expect(prompt).toContain("https://example.com/dashboard");
      expect(prompt).toContain(".nav a");
      expect(prompt).toContain("list_files");
    });

    it("returns the model-reported filePath alongside the fix", async () => {
      createMock.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed content", filePath: "app/dashboard/page.tsx" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      const { result } = await client.generateFix(locatorLessInput());

      expect(result).toEqual({ applicable: true, reason: undefined, newContent: "fixed content", filePath: "app/dashboard/page.tsx" });
    });

    it("still supports declining with a question, same as a known-file finding", async () => {
      createMock.mockResolvedValueOnce({
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "propose_fix",
            input: { applicable: false, reason: "Which file renders the page at https://example.com/dashboard?", newContent: null, filePath: null },
          },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 30 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      const { result } = await client.generateFix(locatorLessInput());

      expect(result).toEqual({
        applicable: false,
        reason: "Which file renders the page at https://example.com/dashboard?",
        newContent: undefined,
        filePath: undefined,
      });
    });

    it("folds a developer's answer (from a Q&A retry) into the locator-less prompt", async () => {
      createMock.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed", filePath: "app/dashboard/page.tsx" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      await client.generateFix(locatorLessInput({ additionalContext: "it's app/dashboard/page.tsx" }));

      const prompt = createMock.mock.calls[0][0].messages[0].content;
      expect(prompt).toContain("it's app/dashboard/page.tsx");
    });

    it("read_file sees an earlier finding's already-applied change instead of the stale repo content (found live: a broken-link fix and an alt-text fix both targeting the same file — the second one silently discarded the first until this was fixed)", async () => {
      createMock
        .mockResolvedValueOnce({
          content: [{ type: "tool_use", id: "t1", name: "read_file", input: { path: "app/dashboard/page.tsx" } }],
          stop_reason: "tool_use",
          usage: { input_tokens: 100, output_tokens: 10 },
        })
        .mockResolvedValueOnce({
          content: [{ type: "tool_use", id: "t2", name: "propose_fix", input: { applicable: true, reason: null, newContent: "final content", filePath: "app/dashboard/page.tsx" } }],
          stop_reason: "tool_use",
          usage: { input_tokens: 100, output_tokens: 10 },
        });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      await client.generateFix(
        locatorLessInput({
          // The real repo/original content — should NOT be what read_file returns.
          repo: fakeRepo({ "app/dashboard/page.tsx": "ORIGINAL content, pre-batch" }),
          changedFiles: [{ path: "app/dashboard/page.tsx", newContent: "content already fixed earlier in this same batch" }],
        }),
      );

      const toolResultMessage = createMock.mock.calls[1][0].messages.at(-1);
      expect(toolResultMessage.content[0].content).toBe("content already fixed earlier in this same batch");
    });
  });

  describe("prompt caching", () => {
    it("puts the fixed instructions in a cached system block, and per-finding detail in the user message", async () => {
      createMock.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      await client.generateFix(baseInput());

      const call = createMock.mock.calls[0][0];
      expect(call.system).toEqual([expect.objectContaining({ type: "text", cache_control: { type: "ephemeral" } })]);
      // The cached block never mentions this specific finding — only the
      // user message does, or caching across different findings would be
      // a no-op (every call's "cacheable" prefix would differ anyway).
      expect(call.system[0].text).not.toContain("N+1 query");
      expect(call.messages[0].content).toContain("N+1 query");
    });

    it("uses byte-identical system text across two different findings, so the second call is cacheable against the first", async () => {
      createMock.mockResolvedValue({
        content: [{ type: "tool_use", id: "t1", name: "propose_fix", input: { applicable: true, reason: null, newContent: "fixed" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      await client.generateFix(baseInput({ findingTitle: "N+1 query" }));
      await client.generateFix(baseInput({ findingTitle: "Missing rate limiting", filePath: "src/api/tasks.ts" }));

      const [firstSystem, secondSystem] = createMock.mock.calls.map((call) => call[0].system[0].text);
      expect(firstSystem).toBe(secondSystem);
    });

    it("also caches the test-writer system prompt, with the ecosystem convention hint in the user message instead", async () => {
      createMock.mockResolvedValueOnce({
        content: [
          { type: "tool_use", id: "t1", name: "propose_test_file", input: { applicable: true, reason: null, testFilePath: "x.test.ts", testFileContent: "y" } },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 50 },
      });

      const client = new AnthropicLlmFixClient("claude-opus-5");
      await client.proposeTestFile({
        findingTitle: "No automated tests found",
        findingDetail: "x",
        ecosystem: "npm",
        repo: fakeRepo(),
      });

      const call = createMock.mock.calls[0][0];
      expect(call.system[0].cache_control).toEqual({ type: "ephemeral" });
      // "describe/it" only appears in the npm ecosystem's convention hint,
      // not in the shared static instructions — confirms the hint moved to
      // the (uncached) user message rather than leaking into the system block.
      expect(call.system[0].text).not.toContain("describe/it");
      expect(call.messages[0].content).toContain("describe/it");
    });
  });
});
