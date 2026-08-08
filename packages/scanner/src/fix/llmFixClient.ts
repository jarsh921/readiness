import Anthropic, { APIError, AnthropicError } from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import type { LlmFixUsage } from "./llmCost.js";

const LlmFixResultSchema = z.object({
  applicable: z.boolean(),
  /** required when applicable is false — the model's own reason for declining */
  reason: z.string().optional(),
  /** required when applicable is true — the FULL new file content, not a diff */
  newContent: z.string().optional(),
});

export type LlmFixResult = z.infer<typeof LlmFixResultSchema>;

export interface GenerateFixInput {
  findingTitle: string;
  findingDetail: string;
  /** the finding's own remediation.guidance, when present — real fix instructions already written for this exact check */
  findingGuidance?: string;
  filePath: string;
  fileContent: string;
}

export interface GenerateFixOutput {
  /** undefined only on refusal or an unparseable response — treated as "no usable fix", same as the model itself declining */
  result: LlmFixResult | undefined;
  usage: LlmFixUsage;
}

/**
 * Injectable seam: generateLlmFix.ts's guardrail logic (locator checks, size
 * caps, budget, path validation) is testable against a mock of this
 * interface with no API key and no network call — same pattern as
 * packages/agent/src/llmClient.ts's LlmClient.
 */
export interface LlmFixClient {
  generateFix(input: GenerateFixInput): Promise<GenerateFixOutput>;
}

// Full-file rewrites of code can run long relative to their char count —
// generous headroom over the ~300-line/~12,000-char file size cap enforced
// upstream in generateLlmFix.ts, so a real fix response isn't truncated.
const MAX_TOKENS = 16000;

export class AnthropicLlmFixClient implements LlmFixClient {
  private readonly client: Anthropic;

  constructor() {
    // Bare constructor — resolves ANTHROPIC_API_KEY from the environment,
    // same as packages/agent/src/llmClient.ts's AnthropicLlmClient. The
    // route checks the key is present before ever constructing this client.
    this.client = new Anthropic();
  }

  async generateFix(input: GenerateFixInput): Promise<GenerateFixOutput> {
    const fallbackUsage: LlmFixUsage = { inputTokens: 0, outputTokens: 0 };

    let response;
    try {
      response = await this.client.messages.parse({
        model: "claude-opus-5",
        max_tokens: MAX_TOKENS,
        output_config: { format: zodOutputFormat(LlmFixResultSchema) },
        messages: [{ role: "user", content: buildFixPrompt(input) }],
      });
    } catch (err) {
      // Same posture as llmClient.ts: a real API failure (auth, rate limit,
      // connection) is an APIError subclass and should still propagate —
      // only a schema-validation failure is folded into the graceful
      // "no usable fix" path.
      if (isStructuredOutputParseError(err)) return { result: undefined, usage: fallbackUsage };
      throw err;
    }

    const usage: LlmFixUsage = { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };

    if (response.stop_reason === "refusal" || !response.parsed_output) {
      return { result: undefined, usage };
    }

    return { result: response.parsed_output, usage };
  }
}

export function isStructuredOutputParseError(err: unknown): boolean {
  return err instanceof AnthropicError && !(err instanceof APIError);
}

function buildFixPrompt(input: GenerateFixInput): string {
  return [
    "You are fixing one specific, narrowly-scoped issue found by an automated readiness scanner in a real production codebase.",
    "This fix will be opened as a pull request for a human to review — it will NEVER be auto-merged. Still, produce a correct, minimal, production-safe change: only touch what's needed to address the finding below, preserve all unrelated code and formatting exactly as-is, and do not refactor, reformat, or \"improve\" anything else in the file.",
    "",
    `Finding: ${input.findingTitle}`,
    `Detail: ${input.findingDetail}`,
    input.findingGuidance ? `Suggested remediation: ${input.findingGuidance}` : undefined,
    "",
    `File: ${input.filePath}`,
    "--- current file content ---",
    input.fileContent,
    "--- end file content ---",
    "",
    "If you can produce a safe, correct, minimal fix for this exact finding using only what's shown above, set applicable to true and return the FULL new file content in newContent — every line of the file, unchanged except for your fix. Never return a diff or a partial excerpt.",
    "If you cannot safely fix this from the file content alone — it genuinely needs information not shown here, the finding doesn't actually apply to what you see, or a correct fix would require touching files not shown to you — set applicable to false and explain why in reason. Do not guess or produce a partial/best-effort fix in that case; declining is the correct, safe choice.",
  ].filter((line): line is string => line !== undefined).join("\n");
}
