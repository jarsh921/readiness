import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Ecosystem, Finding, RepoHandle } from "@readiness/core";
import type { FixResult } from "./index.js";
import type { FixedFile } from "./computeFixesForPR.js";
import type { TestWriterClient } from "./llmFixClient.js";
import type { LlmFixBudget } from "./llmCost.js";
import { materializeRepoToDisk } from "../repo/materializeRepoToDisk.js";
import { installDependencies, runTests } from "./runTestSuite.js";
import { allDependencyNames } from "../repo/allDependencyNames.js";

const CHECK_ID = "functional.missing-test-coverage";
const NPM_TEST_FRAMEWORKS = ["vitest", "jest", "mocha", "ava", "tap"];
const MAVEN_TEST_MARKERS = ["junit", "spring-boot-starter-test"];

export interface WriteTestSuiteFixResult {
  fixResult: FixResult;
  changedFile?: FixedFile;
}

/**
 * Writes ONE new test file for a repo confirmed to have zero automated
 * tests in some ecosystem, and — unlike every other LLM fix in this
 * codebase — actually installs real dependencies and RUNS the generated
 * test for real before ever including it in a PR, instead of trusting the
 * model's output blindly. A test that passes without exercising real
 * behavior is worse than no test (looks like coverage that doesn't exist),
 * so "the model said it's fine" isn't good enough here the way it is for a
 * config scaffold.
 *
 * Only the unit/integration "no tests at all" finding variant — the e2e
 * variant (functional.missing-test-coverage:no-e2e:npm) needs an entirely
 * different capability (booting the actual app, driving a real browser)
 * this doesn't have yet and stays a manual/guided finding for now.
 *
 * At most one attempt per PR request even if multiple ecosystems in the
 * repo lack tests — this is meaningfully more expensive (real dependency
 * install + test run, not just an LLM call) than every other fix in this
 * codebase, so it doesn't multiply the way e.g. per-dependency CVE fixes do.
 */
export async function writeTestSuiteFix(findings: Finding[], repo: RepoHandle, client: TestWriterClient, budget: LlmFixBudget): Promise<WriteTestSuiteFixResult> {
  const prefix = `${CHECK_ID}:no-tests:`;
  const candidate = findings.find((f) => f.id.startsWith(prefix));
  if (!candidate) {
    return { fixResult: { checkId: CHECK_ID, files: [], applied: false, skipped: true, reason: "no unit/integration test-coverage finding to act on" } };
  }

  const ecosystem = candidate.id.slice(prefix.length) as Ecosystem;

  const hasFramework = await hasTestFramework(repo, ecosystem);
  if (!hasFramework) {
    return {
      fixResult: {
        checkId: CHECK_ID,
        findingId: candidate.id,
        files: [],
        applied: false,
        skipped: true,
        reason: `no test framework dependency found for ${ecosystem} — add one (vitest/jest, pytest, or JUnit) before an automated test can be written and verified`,
      },
    };
  }

  // Checked before doing any real work — a request already at its ceiling
  // shouldn't materialize a repo and install dependencies just to discard
  // the result.
  if (!budget.hasBudget()) {
    return { fixResult: { checkId: CHECK_ID, findingId: candidate.id, files: [], applied: false, skipped: true, reason: "fix budget for this PR reached — remaining findings left for manual review" } };
  }

  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "readiness-testwriter-"));
    await materializeRepoToDisk(repo, dir);

    const install = await installDependencies(dir, ecosystem);
    if (!install.ok) {
      return {
        fixResult: {
          checkId: CHECK_ID,
          findingId: candidate.id,
          files: [],
          applied: false,
          skipped: true,
          reason: `couldn't install dependencies to write and verify a real test: ${install.error ?? "unknown error"}`,
        },
      };
    }

    const { result: proposal, usage } = await client.proposeTestFile({
      findingTitle: candidate.title,
      findingDetail: candidate.detail,
      findingGuidance: candidate.remediation.guidance,
      ecosystem,
      repo,
      remainingBudgetUsd: budget.remaining(),
    });
    // Recorded regardless of outcome below — a call the model declined, or
    // one that came back unparseable, still spent real input/output tokens.
    budget.record(usage);

    if (!proposal) {
      return { fixResult: { checkId: CHECK_ID, findingId: candidate.id, files: [], applied: false, skipped: true, reason: "model declined or returned an unusable response" } };
    }
    if (!proposal.applicable || !proposal.testFilePath || !proposal.testFileContent) {
      return {
        fixResult: {
          checkId: CHECK_ID,
          findingId: candidate.id,
          files: [],
          applied: false,
          skipped: true,
          reason: proposal.reason ?? "model determined no test could be safely written",
          declineNeedsHumanInput: true,
        },
      };
    }

    const testFilePath = join(dir, proposal.testFilePath);
    await mkdir(dirname(testFilePath), { recursive: true });
    await writeFile(testFilePath, proposal.testFileContent, "utf-8");

    const testRun = await runTests(dir, ecosystem);
    if (!testRun.ok) {
      return {
        fixResult: {
          checkId: CHECK_ID,
          findingId: candidate.id,
          files: [],
          applied: false,
          skipped: true,
          reason: `generated a test, but it didn't pass when actually run — declining rather than opening a PR with a broken test (${testRun.error ?? testRun.stderr.slice(0, 300)})`,
        },
      };
    }

    return {
      fixResult: { checkId: CHECK_ID, findingId: candidate.id, files: [proposal.testFilePath], applied: true, skipped: false },
      changedFile: { path: proposal.testFilePath, newContent: proposal.testFileContent },
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function hasTestFramework(repo: RepoHandle, ecosystem: Ecosystem): Promise<boolean> {
  if (ecosystem === "npm") {
    const deps = await allDependencyNames(repo);
    return NPM_TEST_FRAMEWORKS.some((name) => deps.has(name));
  }
  if (ecosystem === "pip") {
    const raw = await repo.readFile("requirements.txt");
    return raw !== undefined && /pytest/i.test(raw);
  }
  return [...repo.mavenAllCoordinates].some((coord) => MAVEN_TEST_MARKERS.some((marker) => coord.toLowerCase().includes(marker)));
}
