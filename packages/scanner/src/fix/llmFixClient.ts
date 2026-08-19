import Anthropic from "@anthropic-ai/sdk";
import type { Ecosystem, RepoReader } from "@readiness/core";
import { llmFixCostOf, type LlmFixUsage } from "./llmCost.js";
import type { FixedFile } from "./computeFixesForPR.js";

export interface LlmFixResult {
  applicable: boolean;
  /** required when applicable is false — the model's own reason for declining */
  reason?: string;
  /** required when applicable is true — the FULL new file content, not a diff */
  newContent?: string;
  /**
   * Only meaningful when filePath/fileContent weren't given upfront (a
   * locator-less finding, see below) — the repo-relative path the model
   * itself found and edited via read_file/list_files. Undefined whenever a
   * file was already known going in.
   */
  filePath?: string;
}

export interface GenerateFixInput {
  findingTitle: string;
  findingDetail: string;
  /** the finding's own remediation.guidance, when present — real fix instructions already written for this exact check */
  findingGuidance?: string;
  /**
   * Undefined for a locator-less finding (live/crawl-based — see
   * LLM_FIXABLE_WITHOUT_FILE_LOCATOR in llmFixAllowlist.ts) — the model must
   * locate the real file itself via read_file/list_files, guided by
   * locatorUrl/locatorSelector below, and report which one it edited.
   */
  filePath?: string;
  fileContent?: string;
  /** Only set for a locator-less finding — the live URL the issue was detected at, the model's main clue for finding the right source file. */
  locatorUrl?: string;
  /** Only set for a locator-less finding, when the check also captured a CSS selector (e.g. the specific image or form element). */
  locatorSelector?: string;
  /**
   * A human's reply to a question this same finding declined with on an
   * earlier attempt (see the PR-comment Q&A flow) — folded into the prompt
   * as the answer that should unblock the fix this time.
   */
  additionalContext?: string;
  /**
   * Read-only repo access for the read_file/list_files tools below — lets
   * the model pull in a lockfile, a config file, or another module it needs
   * to safely decide, instead of always declining "can't tell from this
   * file alone" the way a single-file-only prompt forces it to. Only the
   * minimal readFile/glob surface, not the full RepoHandle — this path
   * never needs dependency-version maps or package.json.
   */
  repo: RepoReader;
  /**
   * The batch's own in-progress output (same array computeLlmFixesForPR
   * threads through generateLlmFix.ts) — read_file checks this BEFORE
   * falling back to repo.readFile. Without this, a locator-less finding
   * that reads its target file via the read_file tool (rather than having
   * fileContent handed to it up front) would see the ORIGINAL repo content
   * even when an earlier finding in this same batch already rewrote that
   * exact file — silently discarding that earlier fix once this finding's
   * own (stale-based) newContent got written back. Found live: two
   * locator-less findings (a broken link and a missing alt attribute) both
   * targeting app/page.tsx in the same PR — only the second one's fix
   * survived until this was added.
   */
  changedFiles?: FixedFile[];
  /**
   * Headroom (USD) left in this PR's shared budget before this finding
   * starts. generateFix tracks its OWN running cost against this and forces
   * a final answer once it would be exceeded —
   * without this, a single finding's multi-round exploration had no cost
   * check at all until the whole call returned (the shared LlmFixBudget is
   * only updated after generateFix resolves), so one finding reading
   * several large files across MAX_TOOL_ROUNDS could spend well past the
   * intended per-PR ceiling before anything noticed. Optional so tests that
   * don't care about budget enforcement can omit it (no cap applied).
   */
  remainingBudgetUsd?: number;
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

export interface ProposeTestFileResult {
  applicable: boolean;
  /** required when applicable is false — the model's own reason for declining */
  reason?: string;
  /** required when applicable is true — repo-relative path for the NEW test file */
  testFilePath?: string;
  /** required when applicable is true — the full content of that new file */
  testFileContent?: string;
}

export interface ProposeTestFileInput {
  findingTitle: string;
  findingDetail: string;
  findingGuidance?: string;
  /** Which ecosystem's test conventions to follow. */
  ecosystem: Ecosystem;
  /** Read-only repo access for the same read_file/list_files tools generateFix uses. Used to find real business logic worth testing when targetFilePath isn't given, or to read sibling files for convention when it is. */
  repo: RepoReader;
  remainingBudgetUsd?: number;
  /**
   * When set, write a test for THIS specific already-identified file
   * instead of exploring the repo to find something worth testing (the
   * functional.coverage-report-analysis path — writeTestSuiteFix.ts already
   * knows exactly which under-tested file each finding names, unlike the
   * "zero tests in this repo at all" path this was originally built for).
   * targetFileContent must be set whenever targetFilePath is.
   */
  targetFilePath?: string;
  targetFileContent?: string;
}

export interface ProposeTestFileOutput {
  result: ProposeTestFileResult | undefined;
  usage: LlmFixUsage;
}

/**
 * Separate from LlmFixClient: generateFix's whole contract (read ONE named
 * file, propose new content for THAT SAME file) doesn't fit test-writing —
 * there's no locator to rewrite, the job is "explore, then create a new
 * file." Implemented on the same AnthropicLlmFixClient class below (shares
 * the constructor/API key setup) rather than a second class.
 */
export interface TestWriterClient {
  proposeTestFile(input: ProposeTestFileInput): Promise<ProposeTestFileOutput>;
}

// Full-file rewrites of code can run long relative to their char count —
// generous headroom over the ~300-line/~12,000-char file size cap enforced
// upstream in generateLlmFix.ts, so a real fix response isn't truncated.
const MAX_TOKENS = 16000;

// Bounds how many read_file/list_files round trips one finding can spend
// before it's forced to answer with propose_fix (see tool_choice below).
// Most fixes never touch these tools at all and resolve in round 0 — this
// only bounds the rare case that actually needs extra context, so it's
// deliberately tight rather than generous.
const MAX_TOOL_ROUNDS = 4;

// Caps how much of a requested file's content is handed back through
// read_file — keeps one oversized lockfile from dominating the prompt for
// the rest of the loop. Generous relative to Opus 5's context window; this
// exists to bound a single tool result, not overall spend. Found live at
// 60,000: a real (not even unusually large) package-lock.json — ~385,000
// chars — blew straight through that cap, forcing the model to decline a
// genuinely fixable finding with a question instead of confirming it from
// the file. Raised well past that; dependencyCves.ts also now puts the
// specific resolved node_modules path directly in the finding text so most
// lockfile questions shouldn't need a read_file call here at all — this cap
// is now mainly defense-in-depth for other large files.
const MAX_TOOL_READ_CHARS = 500_000;

const READ_FILE_TOOL: Anthropic.Tool = {
  name: "read_file",
  description:
    "Read another file from this repository by its repo-relative path (e.g. package-lock.json, a config file, another module). Use this when the file shown in the prompt isn't enough context to safely decide — you may call this more than once. Returns the file's content, or an error string if it doesn't exist or is too large to include.",
  input_schema: {
    type: "object",
    properties: { path: { type: "string", description: "Repo-relative file path, e.g. package-lock.json" } },
    required: ["path"],
    additionalProperties: false,
  },
};

const LIST_FILES_TOOL: Anthropic.Tool = {
  name: "list_files",
  description:
    'List repo files matching a glob pattern (e.g. "**/package-lock.json", "src/**/*.config.js"). Use this to find a file whose exact path you don\'t already know.',
  input_schema: {
    type: "object",
    properties: { pattern: { type: "string", description: "A glob pattern, e.g. **/package-lock.json" } },
    required: ["pattern"],
    additionalProperties: false,
  },
};

// The "final answer" is itself a tool call, not a text response — this is
// what lets the model freely interleave read_file/list_files calls with
// deciding, rather than needing a separate structured-output turn at the
// end. strict:true guarantees a valid shape; reason/newContent are typed
// nullable (not simply omitted) because strict schemas don't support
// conditionally-required fields — see parseProposal below for the mapping
// back to LlmFixResult's optional fields.
const PROPOSE_FIX_TOOL: Anthropic.Tool = {
  name: "propose_fix",
  description: "Give your final answer for this finding — either the fix, or why you're declining.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      applicable: { type: "boolean", description: "true if you're providing a safe fix in newContent; false if you're declining" },
      reason: {
        type: ["string", "null"],
        description:
          "Required (non-null) when applicable is false: your reason for declining, or — if a human could unblock you by answering one direct question — that exact question. Null when applicable is true.",
      },
      newContent: {
        type: ["string", "null"],
        description: "Required (non-null) when applicable is true: the FULL new content of the file named in the prompt, not a diff. Null when applicable is false.",
      },
      filePath: {
        type: ["string", "null"],
        description:
          "Only when applicable is true AND the prompt did NOT already tell you which file to edit: the exact repo-relative path of the file you found and edited via read_file. Null whenever a file was already given to you, or when applicable is false.",
      },
    },
    required: ["applicable", "reason", "newContent", "filePath"],
    additionalProperties: false,
  },
};

const TOOLS = [READ_FILE_TOOL, LIST_FILES_TOOL, PROPOSE_FIX_TOOL];

// The test-writing "final answer" — same strict-tool-call pattern as
// PROPOSE_FIX_TOOL, but shaped for "here's a NEW file" instead of "here's
// the rewritten content of the file you were given," since there's no
// locator to rewrite.
const PROPOSE_TEST_FILE_TOOL: Anthropic.Tool = {
  name: "propose_test_file",
  description: "Give your final answer — either a new test file to add, or why you're declining.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      applicable: { type: "boolean", description: "true if you're providing a test file in testFilePath/testFileContent; false if you're declining" },
      reason: {
        type: ["string", "null"],
        description:
          "Required (non-null) when applicable is false: your reason for declining, or — if a human could unblock you by answering one direct question — that exact question. Null when applicable is true.",
      },
      testFilePath: {
        type: ["string", "null"],
        description: "Required (non-null) when applicable is true: repo-relative path for the new test file, following this ecosystem's naming convention. Null when applicable is false.",
      },
      testFileContent: {
        type: ["string", "null"],
        description: "Required (non-null) when applicable is true: the full content of the new test file. Null when applicable is false.",
      },
    },
    required: ["applicable", "reason", "testFilePath", "testFileContent"],
    additionalProperties: false,
  },
};

const TEST_WRITER_TOOLS = [READ_FILE_TOOL, LIST_FILES_TOOL, PROPOSE_TEST_FILE_TOOL];

// Sonnet over Opus: single-file rewrites guided by a strict tool schema and
// per-check remediation guidance already written into the finding — not the
// class of task that needs Opus-tier reasoning. Found live: $0.51 for one
// demo PR's worth of fixes on Opus was judged too expensive; Sonnet 5 is
// $3/$15 per Mtok vs Opus 5's $5/$25 (see llmCost.ts, which must stay in
// sync with whatever model this actually is).
export const DEFAULT_LLM_FIX_MODEL = "claude-sonnet-5";

export class AnthropicLlmFixClient implements LlmFixClient, TestWriterClient {
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(model: string = DEFAULT_LLM_FIX_MODEL) {
    // Bare constructor — resolves ANTHROPIC_API_KEY from the environment,
    // same as packages/agent/src/llmClient.ts's AnthropicLlmClient. The
    // route checks the key is present before ever constructing this client.
    this.client = new Anthropic();
    this.model = model;
  }

  async generateFix(input: GenerateFixInput): Promise<GenerateFixOutput> {
    const { proposal, usage } = await this.runToolLoop(
      FIX_SYSTEM_PROMPT,
      buildFixPrompt(input),
      TOOLS,
      "propose_fix",
      input.repo,
      input.changedFiles,
      input.remainingBudgetUsd,
    );
    return { result: proposal ? parseProposal(proposal.input) : undefined, usage };
  }

  async proposeTestFile(input: ProposeTestFileInput): Promise<ProposeTestFileOutput> {
    const { proposal, usage } = await this.runToolLoop(
      TEST_WRITER_SYSTEM_PROMPT,
      buildTestWriterPrompt(input),
      TEST_WRITER_TOOLS,
      "propose_test_file",
      input.repo,
      undefined,
      input.remainingBudgetUsd,
    );
    return { result: proposal ? parseTestFileProposal(proposal.input) : undefined, usage };
  }

  /**
   * Shared read_file/list_files/round-cap/budget-cap loop — the only
   * difference between generateFix and proposeTestFile is the prompt, the
   * tool set, and the name of the "final answer" tool; everything about
   * *how* the model gets to that answer (explore, then decide) is identical.
   *
   * `system` is the fixed instructional text (identical across every
   * finding in a PR — up to MAX_LLM_FINDINGS_PER_PR calls), cached via
   * cache_control; `initialPrompt` is the per-finding detail (title, file
   * content) that changes every call and is never cached. Render order is
   * tools → system → messages, so the cache_control breakpoint on this
   * system block covers both TOOLS and the system text in one cached
   * prefix — found live: a single demo PR's worth of fixes cost $0.51 on
   * an uncached prompt, and the repeated instructional text was most of
   * that on repeat calls within the same PR.
   */
  private async runToolLoop(
    system: string,
    initialPrompt: string,
    tools: Anthropic.Tool[],
    finalToolName: string,
    repo: RepoReader,
    changedFiles: FixedFile[] | undefined,
    remainingBudgetUsd: number | undefined,
  ): Promise<{ proposal: Anthropic.ToolUseBlock | undefined; usage: LlmFixUsage }> {
    const usage: LlmFixUsage = { inputTokens: 0, outputTokens: 0 };
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: initialPrompt }];

    for (let round = 0; ; round++) {
      // Same "force the final answer" trigger as the round-count cap below,
      // but cost-based: this finding's own cumulative spend so far (prior
      // rounds only — this round hasn't happened yet) against the headroom
      // it started with. Skipped entirely when the caller didn't pass a
      // budget (e.g. tests).
      const overBudget = remainingBudgetUsd !== undefined && llmFixCostOf(usage, this.model) >= remainingBudgetUsd;

      const response = await this.client.messages.create({
        model: this.model,
        max_tokens: MAX_TOKENS,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        tools,
        // Once a finding has spent its round budget on read_file/list_files
        // without deciding, or has burned through its cost headroom, force
        // the final tool so the loop can't run indefinitely — the model
        // must answer with whatever it's gathered.
        tool_choice: round >= MAX_TOOL_ROUNDS || overBudget ? { type: "tool", name: finalToolName } : { type: "auto" },
        messages,
      });

      usage.inputTokens += response.usage.input_tokens;
      usage.outputTokens += response.usage.output_tokens;

      if (response.stop_reason === "refusal") return { proposal: undefined, usage };

      const proposal = response.content.find((block): block is Anthropic.ToolUseBlock => block.type === "tool_use" && block.name === finalToolName);
      if (proposal) return { proposal, usage };

      const toolUseBlocks = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
      if (toolUseBlocks.length === 0) {
        // Only text, no tool call at all, and it never reached the final
        // tool — same "no usable answer" outcome as a refusal or a bad parse.
        return { proposal: undefined, usage };
      }

      messages.push({ role: "assistant", content: response.content });
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of toolUseBlocks) {
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content: await runReadOnlyTool(block, repo, changedFiles) });
      }
      messages.push({ role: "user", content: toolResults });
    }
  }
}

async function runReadOnlyTool(block: Anthropic.ToolUseBlock, repo: RepoReader, changedFiles: FixedFile[] | undefined): Promise<string> {
  if (block.name === "read_file") {
    const path = (block.input as { path?: unknown }).path;
    if (typeof path !== "string") return "Invalid input: path must be a string.";
    // Check the batch's own in-progress changes first — an earlier finding
    // in this same PR may have already rewritten this exact file, and that
    // change lives in changedFiles, not in the (read-only, never-mutated)
    // repo. See GenerateFixInput.changedFiles's own comment for the live
    // failure this fixes.
    const alreadyChanged = changedFiles?.find((f) => f.path === path);
    const content = alreadyChanged ? alreadyChanged.newContent : await repo.readFile(path);
    if (content === undefined) return `${path} not found in this repo.`;
    if (content.length > MAX_TOOL_READ_CHARS) return `${path} is ${content.length} characters — too large to include here.`;
    return content;
  }
  if (block.name === "list_files") {
    const pattern = (block.input as { pattern?: unknown }).pattern;
    if (typeof pattern !== "string") return "Invalid input: pattern must be a string.";
    const matches = await repo.glob(pattern);
    if (matches.length === 0) return "(no files matched)";
    return matches.slice(0, 200).join("\n");
  }
  return `Unknown tool: ${block.name}`;
}

// strict:true guarantees the shape validates against PROPOSE_FIX_TOOL's
// schema, but this still narrows `unknown` and converts the wire-level
// null-for-"absent" fields back to LlmFixResult's optional-field shape.
function parseProposal(raw: unknown): LlmFixResult | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.applicable !== "boolean") return undefined;
  return {
    applicable: obj.applicable,
    reason: typeof obj.reason === "string" ? obj.reason : undefined,
    newContent: typeof obj.newContent === "string" ? obj.newContent : undefined,
    filePath: typeof obj.filePath === "string" ? obj.filePath : undefined,
  };
}

// strict:true guarantees the shape validates against PROPOSE_TEST_FILE_TOOL's
// schema, but this still narrows `unknown` and converts the wire-level
// null-for-"absent" fields back to ProposeTestFileResult's optional-field shape.
function parseTestFileProposal(raw: unknown): ProposeTestFileResult | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.applicable !== "boolean") return undefined;
  return {
    applicable: obj.applicable,
    reason: typeof obj.reason === "string" ? obj.reason : undefined,
    testFilePath: typeof obj.testFilePath === "string" ? obj.testFilePath : undefined,
    testFileContent: typeof obj.testFileContent === "string" ? obj.testFileContent : undefined,
  };
}

const TEST_CONVENTION_HINT: Record<Ecosystem, string> = {
  npm: "a colocated *.test.ts/*.test.js (or *.spec.ts) file next to what it tests, using whichever test runner is already a devDependency (vitest, jest, etc.) — read package.json to confirm which one and match its existing style (describe/it, assertion syntax).",
  pip: "a test_*.py file (pytest convention) placed near what it tests or under a tests/ directory matching this repo's layout.",
  maven: "a JUnit test class under src/test/java, mirroring the package of the class under test.",
  // Unreachable today — writeTestSuiteFix.ts's ensureTestFramework declines
  // every dotnet/cargo/gradle/ios finding before this prompt is ever built
  // (see its comment for why). Filled in anyway so this Record stays
  // exhaustive over Ecosystem, and so it's ready if that decline is ever
  // lifted.
  dotnet: "an xUnit test class under a *.Tests project, named <ClassUnderTest>Tests.cs, mirroring the namespace of the class under test.",
  cargo: "a #[cfg(test)] mod tests block in the same file as the code under test (the idiomatic Rust convention), or a tests/*.rs integration test file for testing the crate's public API from outside.",
  gradle: "a JUnit/Kotest test class under src/test/java or src/test/kotlin, mirroring the package of the class under test.",
  ios: "an XCTestCase subclass under the *Tests target, named <ClassUnderTest>Tests.swift, with test methods named test<Behavior>().",
};

// Fixed across every finding this runs against (never interpolates
// per-finding or per-ecosystem data — the ecosystem convention hint moved
// into buildTestWriterPrompt below) so it's byte-identical call to call and
// eligible for prompt caching (see runToolLoop's cache_control usage).
const TEST_WRITER_SYSTEM_PROMPT = [
  "You are writing ONE new automated test file for a real production codebase.",
  "This will be opened as a pull request for a human to review — it will NEVER be auto-merged. Still, the test must be genuinely useful: a test that passes without actually exercising real behavior (e.g. asserting a constant equals itself, or mocking away the exact thing it claims to verify) is WORSE than no test at all, because it looks like coverage that doesn't exist. Do not write a vacuous or trivial test.",
  "",
  "Your job, in order:",
  "1. If a specific file is already named in the prompt below, that's your target — read it (it's given directly, or use read_file if you need the latest content) and write a test for its real behavior. Otherwise, use read_file / list_files to explore this repository and find ONE piece of real, meaningful logic worth testing first — a calculation, a validation rule, a data transformation, an API handler's actual behavior. Not a trivial getter, not pure styling/markup, not a third-party library's own code.",
  "2. Confirm a usable test framework is ALREADY a declared dependency for this ecosystem (e.g. check package.json's devDependencies for vitest/jest, requirements.txt for pytest, pom.xml for JUnit/spring-boot-starter-test). Do not introduce a new test-framework dependency yourself — if none is present, decline and say so; a human needs to add one first.",
  "3. Write ONE test file following this ecosystem's normal convention, given below — use read_file/list_files to check for an existing sibling test file first and match its style if one exists.",
  "4. The test must be runnable exactly as-is against the repo's existing dependencies — no new imports the repo doesn't already have available.",
  "",
  "When ready, call propose_test_file. If you found something real and meaningful to test, and a usable test framework already exists, set applicable to true with testFilePath and testFileContent (the full file, not a diff).",
  "If there's no test framework dependency at all yet, or nothing in this repo is safely/meaningfully testable without business context you don't have, set applicable to false and explain why in reason:",
  "- If a human with repo context could unblock you by answering ONE direct question, phrase reason as that exact question.",
  "- Otherwise explain why in reason as a normal explanation, not a question.",
  "Do not guess or produce a low-value placeholder test in either case — declining is the correct, safe choice.",
].join("\n");

function buildTestWriterPrompt(input: ProposeTestFileInput): string {
  const header = [
    `Finding: ${input.findingTitle}`,
    `Detail: ${input.findingDetail}`,
    input.findingGuidance ? `Suggested approach: ${input.findingGuidance}` : undefined,
  ];

  if (input.targetFilePath !== undefined && input.targetFileContent !== undefined) {
    return [
      ...header,
      "",
      `Write a test for this specific file: ${input.targetFilePath}`,
      "--- current file content ---",
      input.targetFileContent,
      "--- end file content ---",
      "",
      `This ecosystem's test file convention: ${TEST_CONVENTION_HINT[input.ecosystem]}`,
    ].filter((line): line is string => line !== undefined).join("\n");
  }

  return [
    ...header,
    "",
    `This ecosystem's test file convention: ${TEST_CONVENTION_HINT[input.ecosystem]}`,
  ].filter((line): line is string => line !== undefined).join("\n");
}

// Fixed across every finding — no per-finding data — so it's byte-identical
// call to call and eligible for prompt caching (see runToolLoop).
const FIX_SYSTEM_PROMPT = [
  "You are fixing one specific, narrowly-scoped issue found by an automated readiness scanner in a real production codebase.",
  "This fix will be opened as a pull request for a human to review — it will NEVER be auto-merged. Still, produce a correct, minimal, production-safe change: only touch what's needed to address the finding below, preserve all unrelated code and formatting exactly as-is, and do not refactor, reformat, or \"improve\" anything else in the file.",
  "",
  "If the file given to you isn't enough to safely decide — e.g. you need to see a lockfile to know which package pulls in a transitive dependency, or another file's exact content — call read_file (or list_files first if you don't know the exact path) before deciding. You may call these more than once.",
  "Sometimes no file is given to you at all — the finding was detected live (a URL, maybe a CSS selector) with no source file identified automatically. In that case you must locate the real file yourself: use list_files/read_file, starting from the URL path (for a typical app-router or pages-router app the URL usually maps directly to a route file, e.g. /reports -> app/reports/page.tsx or pages/reports.tsx) or by searching for distinctive text/attributes the finding mentions. Always call read_file on the exact file you intend to change before proposing anything — never fabricate file content you haven't actually read.",
  "When you're ready to answer, call propose_fix. If you can produce a safe, correct, minimal fix for this exact finding, set applicable to true and put the FULL new file content in newContent — every line of the file, unchanged except for your fix, never a diff or partial excerpt. If no file was given to you upfront, also set filePath to the exact repo-relative path of the file you found and edited; leave it null whenever a file was already given to you.",
  "Never fabricate a plausible-sounding value you can't verify from the repo itself — a domain name, an API endpoint, a config value, an allowed origin, anything like that. If a fix needs a value like this and you can't find it authoritatively in the repo (an existing config, an env var, another endpoint's already-correct behavior), that's exactly the kind of thing to ask about instead of inventing — a wrong guess here can be worse than the original finding (e.g. a made-up 'trusted' origin in a CORS allowlist would be a real security regression).",
  "If you cannot safely fix this even after reading what you need — including not being able to confidently identify the right file for a locator-less finding, or not being able to verify a value the fix depends on — set applicable to false and explain why in reason:",
  "- If a human with repo context could unblock you by answering ONE direct question (e.g. which package actually declares a dependency, what a config value should be, what the intended behavior is) that you couldn't answer yourself even by reading more files, phrase reason as that exact question — specific enough to answer in a sentence, addressed to the developer, not a general explanation of the problem.",
  "- If the finding doesn't actually apply to what you see, or no answer a human could give would make this safely fixable (e.g. it genuinely requires editing other files), explain why in reason as a normal explanation, not a question.",
  "Do not guess or produce a partial/best-effort fix in either case — declining is the correct, safe choice.",
].join("\n");

function buildFixPrompt(input: GenerateFixInput): string {
  const header = [
    `Finding: ${input.findingTitle}`,
    `Detail: ${input.findingDetail}`,
    input.findingGuidance ? `Suggested remediation: ${input.findingGuidance}` : undefined,
  ];
  const answerFollowup = input.additionalContext
    ? `\nA developer answered this question about an earlier attempt at this same fix: ${input.additionalContext}\nUse that answer to ${input.filePath ? "complete the fix now" : "find and fix the right file now"} — it exists specifically to unblock whatever you were missing before.`
    : undefined;

  if (input.filePath !== undefined && input.fileContent !== undefined) {
    return [
      ...header,
      "",
      `File: ${input.filePath}`,
      "--- current file content ---",
      input.fileContent,
      "--- end file content ---",
      answerFollowup,
    ].filter((line): line is string => line !== undefined).join("\n");
  }

  return [
    ...header,
    input.locatorUrl ? `Detected at URL: ${input.locatorUrl}` : undefined,
    input.locatorSelector ? `Detected element (CSS selector): ${input.locatorSelector}` : undefined,
    "",
    "This finding came from a live/crawl-based check, not a specific source file — no file was identified automatically. Use list_files and read_file to find the real source file, then propose your fix with filePath set to the exact path you edited.",
    answerFollowup,
  ].filter((line): line is string => line !== undefined).join("\n");
}
