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
const COVERAGE_CHECK_ID = "functional.coverage-report-analysis";
const NPM_TEST_FRAMEWORKS = ["vitest", "jest", "mocha", "ava", "tap"];
const MAVEN_TEST_MARKERS = ["junit", "spring-boot-starter-test"];
const NPM_DEFAULT_FRAMEWORK_SPEC = { name: "vitest", version: "^2.0.0" };
const PYTHON_PYTEST_SPEC = "pytest>=8.0.0";
// Real cost per file (one LLM call each) plus one shared install+test-run
// cycle for the whole batch — capped lower than computeFixPR.ts's general
// MAX_LLM_FINDINGS_PER_PR (8) since each of these also burns wall-clock
// inside that one shared install+test run, not just an LLM round-trip.
const MAX_COVERAGE_TEST_FILES_PER_PR = 3;

export interface WriteTestSuiteFixResult {
  fixResult: FixResult;
  changedFiles: FixedFile[];
}

interface EnsureTestFrameworkResult {
  applicable: boolean;
  reason?: string;
  /** Files that add the framework — empty when it was already present, i.e. nothing to add. */
  files: FixedFile[];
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
 * Also adds a test framework dependency itself when none is present yet
 * (npm: vitest; pip: pytest; Maven: spring-boot-starter-test, but ONLY for
 * an already-Spring-Boot project — see ensureTestFramework). Found live: a
 * repo with zero tests almost always also has zero test framework, so
 * requiring one to pre-exist made this fix inapplicable to nearly every
 * real repo it was built for.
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
    return { fixResult: { checkId: CHECK_ID, files: [], applied: false, skipped: true, reason: "no unit/integration test-coverage finding to act on" }, changedFiles: [] };
  }

  const ecosystem = candidate.id.slice(prefix.length) as Ecosystem;

  const framework = await ensureTestFramework(repo, ecosystem);
  if (!framework.applicable) {
    return {
      fixResult: {
        checkId: CHECK_ID,
        findingId: candidate.id,
        files: [],
        applied: false,
        skipped: true,
        reason: framework.reason,
        declineNeedsHumanInput: true,
      },
      changedFiles: [],
    };
  }

  // Checked before doing any real work — a request already at its ceiling
  // shouldn't materialize a repo and install dependencies just to discard
  // the result.
  if (!budget.hasBudget()) {
    return { fixResult: { checkId: CHECK_ID, findingId: candidate.id, files: [], applied: false, skipped: true, reason: "fix budget for this PR reached — remaining findings left for manual review" }, changedFiles: [] };
  }

  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "readiness-testwriter-"));
    await materializeRepoToDisk(repo, dir);

    // Apply the framework-addition change(s) to the REAL materialized copy
    // before installing, so the new dependency is actually present for
    // installDependencies/runTests below — these only become part of the
    // fix's own returned changedFiles once everything else succeeds too
    // (see the final return), so a later failure discards them cleanly.
    for (const file of framework.files) {
      await writeRepoFile(dir, file.path, file.newContent);
    }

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
        changedFiles: [],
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
    // Only attached to a FixResult below when applied is true.
    const costUsd = budget.record(usage);

    if (!proposal) {
      return { fixResult: { checkId: CHECK_ID, findingId: candidate.id, files: [], applied: false, skipped: true, reason: "model declined or returned an unusable response" }, changedFiles: [] };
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
        changedFiles: [],
      };
    }

    await writeRepoFile(dir, proposal.testFilePath, proposal.testFileContent);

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
        changedFiles: [],
      };
    }

    const testFile: FixedFile = { path: proposal.testFilePath, newContent: proposal.testFileContent };
    const changedFiles = [...framework.files, testFile];

    return {
      fixResult: { checkId: CHECK_ID, findingId: candidate.id, files: changedFiles.map((f) => f.path), applied: true, skipped: false, costUsd },
      changedFiles,
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface WriteCoverageTestFixesResult {
  fixResults: FixResult[];
  changedFiles: FixedFile[];
}

/** No coverage report tags ecosystem per under-tested file, so infer it from the file's own extension — simple and matches how ensureTestFramework already thinks in per-ecosystem terms. */
function inferEcosystemFromPath(path: string): Ecosystem {
  if (path.endsWith(".py")) return "pip";
  if (path.endsWith(".java")) return "maven";
  return "npm";
}

/**
 * Counterpart to writeTestSuiteFix above, for functional.coverage-report-analysis
 * findings instead of functional.missing-test-coverage — these already name
 * a specific under-tested file (locator.file) with a real correlating risk
 * signal, so there's no exploring to do: the model writes a test targeting
 * that exact file (ProposeTestFileInput.targetFilePath, llmFixClient.ts).
 * Since a coverage report exists at all, a test framework is presumably
 * already configured — ensureTestFramework still runs as a cheap sanity
 * check, but isn't expected to ever need to add one here.
 *
 * Writes up to MAX_COVERAGE_TEST_FILES_PER_PR test files in ONE shared
 * materialize+install+test-run cycle instead of repeating the (expensive)
 * install per finding — a real dependency install dominates wall-clock far
 * more than one extra LLM call does. If the batch's test run fails, every
 * file written this pass is declined together (bisecting which one broke
 * isn't worth the extra install/test cycles it would cost) — still strictly
 * safer than opening a PR with an unverified test.
 *
 * Only ever attempts findings from ONE ecosystem per call (whichever the
 * first candidate finding belongs to) — a repo with under-tested files in
 * more than one ecosystem gets the rest on a later pass rather than this
 * running two separate install cycles in one request.
 */
export async function writeCoverageTestFixes(findings: Finding[], repo: RepoHandle, client: TestWriterClient, budget: LlmFixBudget): Promise<WriteCoverageTestFixesResult> {
  const candidates = findings.filter((f): f is Finding & { locator: { file: string } } => f.checkId === COVERAGE_CHECK_ID && !!f.locator?.file);
  if (candidates.length === 0) {
    return { fixResults: [], changedFiles: [] };
  }

  const ecosystem = inferEcosystemFromPath(candidates[0].locator.file);
  const targeted = candidates.filter((f) => inferEcosystemFromPath(f.locator.file) === ecosystem).slice(0, MAX_COVERAGE_TEST_FILES_PER_PR);

  const framework = await ensureTestFramework(repo, ecosystem);
  if (!framework.applicable) {
    return {
      fixResults: targeted.map((f) => ({
        checkId: COVERAGE_CHECK_ID,
        findingId: f.id,
        files: [],
        applied: false,
        skipped: true,
        reason: framework.reason,
        declineNeedsHumanInput: true,
      })),
      changedFiles: [],
    };
  }

  // Checked before doing any real work — a request already at its ceiling
  // shouldn't materialize a repo and install dependencies just to discard
  // the result.
  if (!budget.hasBudget()) {
    return {
      fixResults: targeted.map((f) => ({
        checkId: COVERAGE_CHECK_ID,
        findingId: f.id,
        files: [],
        applied: false,
        skipped: true,
        reason: "fix budget for this PR reached — remaining findings left for manual review",
      })),
      changedFiles: [],
    };
  }

  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "readiness-coveragetestwriter-"));
    await materializeRepoToDisk(repo, dir);
    for (const file of framework.files) {
      await writeRepoFile(dir, file.path, file.newContent);
    }

    const install = await installDependencies(dir, ecosystem);
    if (!install.ok) {
      return {
        fixResults: targeted.map((f) => ({
          checkId: COVERAGE_CHECK_ID,
          findingId: f.id,
          files: [],
          applied: false,
          skipped: true,
          reason: `couldn't install dependencies to write and verify a real test: ${install.error ?? "unknown error"}`,
        })),
        changedFiles: [],
      };
    }

    const proposedTests: Array<{ finding: Finding; testFile: FixedFile; costUsd: number }> = [];
    const declined: FixResult[] = [];

    for (const finding of targeted) {
      // Re-checked per finding — an earlier finding in this same loop can
      // have spent the rest of the budget.
      if (!budget.hasBudget()) {
        declined.push({
          checkId: COVERAGE_CHECK_ID,
          findingId: finding.id,
          files: [],
          applied: false,
          skipped: true,
          reason: "fix budget for this PR reached — remaining findings left for manual review",
        });
        continue;
      }

      const filePath = finding.locator.file;
      const fileContent = await repo.readFile(filePath);
      if (fileContent === undefined) {
        declined.push({ checkId: COVERAGE_CHECK_ID, findingId: finding.id, files: [filePath], applied: false, skipped: true, reason: `${filePath} not found` });
        continue;
      }

      const { result: proposal, usage } = await client.proposeTestFile({
        findingTitle: finding.title,
        findingDetail: finding.detail,
        findingGuidance: finding.remediation.guidance,
        ecosystem,
        repo,
        remainingBudgetUsd: budget.remaining(),
        targetFilePath: filePath,
        targetFileContent: fileContent,
      });
      // Recorded regardless of outcome below — a call the model declined,
      // or one that came back unparseable, still spent real tokens. Only
      // attached to a FixResult below when this finding's fix is applied.
      const costUsd = budget.record(usage);

      if (!proposal) {
        declined.push({ checkId: COVERAGE_CHECK_ID, findingId: finding.id, files: [filePath], applied: false, skipped: true, reason: "model declined or returned an unusable response" });
        continue;
      }
      if (!proposal.applicable || !proposal.testFilePath || !proposal.testFileContent) {
        declined.push({
          checkId: COVERAGE_CHECK_ID,
          findingId: finding.id,
          files: [filePath],
          applied: false,
          skipped: true,
          reason: proposal.reason ?? "model determined no test could be safely written",
          declineNeedsHumanInput: true,
        });
        continue;
      }

      const testFile: FixedFile = { path: proposal.testFilePath, newContent: proposal.testFileContent };
      await writeRepoFile(dir, testFile.path, testFile.newContent);
      proposedTests.push({ finding, testFile, costUsd });
    }

    if (proposedTests.length === 0) {
      return { fixResults: declined, changedFiles: [] };
    }

    const testRun = await runTests(dir, ecosystem);
    if (!testRun.ok) {
      const runFailureReason = `generated ${proposedTests.length} test file(s) for this batch, but the test suite didn't pass when actually run — declining rather than opening a PR with a broken test (${testRun.error ?? testRun.stderr.slice(0, 300)})`;
      return {
        fixResults: [
          ...declined,
          ...proposedTests.map(({ finding }): FixResult => ({ checkId: COVERAGE_CHECK_ID, findingId: finding.id, files: [], applied: false, skipped: true, reason: runFailureReason })),
        ],
        changedFiles: [],
      };
    }

    return {
      fixResults: [
        ...declined,
        ...proposedTests.map(({ finding, testFile, costUsd }): FixResult => ({ checkId: COVERAGE_CHECK_ID, findingId: finding.id, files: [testFile.path], applied: true, skipped: false, costUsd })),
      ],
      changedFiles: [...framework.files, ...proposedTests.map(({ testFile }) => testFile)],
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function writeRepoFile(dir: string, path: string, content: string): Promise<void> {
  const fullPath = join(dir, path);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf-8");
}

/**
 * Pure decision, no I/O beyond reading via `repo`. When the ecosystem
 * already has a usable test framework, returns applicable:true with an
 * empty files array (nothing to add). Otherwise decides whether adding one
 * is safe:
 * - npm: adds vitest as a devDependency + a "test" script — but only when
 *   no "test" script exists yet. An existing script (even a CRA-style
 *   placeholder) means something is already configured there; guessing
 *   whether it's safe to overwrite is exactly the kind of guess this
 *   codebase avoids elsewhere.
 * - pip: always safe to append pytest to requirements.txt — there's no
 *   competing "script" concept to conflict with.
 * - Maven: ONLY for an already-Spring-Boot project (spring-boot-starter-*
 *   already present) — its parent POM manages spring-boot-starter-test's
 *   version and already wires up surefire correctly. A plain (non-Spring)
 *   Maven project's surefire/JUnit-version wiring varies too much to add
 *   blindly without risking a pom that LOOKS fine but doesn't actually run
 *   the new test — stays a manual finding.
 */
async function ensureTestFramework(repo: RepoHandle, ecosystem: Ecosystem): Promise<EnsureTestFrameworkResult> {
  if (ecosystem === "npm") {
    const deps = await allDependencyNames(repo);
    if (NPM_TEST_FRAMEWORKS.some((name) => deps.has(name))) return { applicable: true, files: [] };

    const packageJsonRaw = await repo.readFile("package.json");
    if (packageJsonRaw === undefined) return { applicable: false, reason: "no package.json found", files: [] };

    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse(packageJsonRaw);
    } catch {
      return { applicable: false, reason: "package.json isn't valid JSON", files: [] };
    }

    const scripts = { ...((pkg.scripts as Record<string, string> | undefined) ?? {}) };
    if (scripts.test) {
      return {
        applicable: false,
        reason: 'a "test" script already exists in package.json but doesn\'t use a known test framework — add one (vitest/jest) manually',
        files: [],
      };
    }

    const devDependencies = { ...((pkg.devDependencies as Record<string, string> | undefined) ?? {}) };
    devDependencies[NPM_DEFAULT_FRAMEWORK_SPEC.name] = NPM_DEFAULT_FRAMEWORK_SPEC.version;
    pkg.devDependencies = devDependencies;
    scripts.test = "vitest run";
    pkg.scripts = scripts;

    return { applicable: true, files: [{ path: "package.json", newContent: JSON.stringify(pkg, null, 2) + "\n" }] };
  }

  if (ecosystem === "pip") {
    const raw = await repo.readFile("requirements.txt");
    if (raw !== undefined && /pytest/i.test(raw)) return { applicable: true, files: [] };
    if (raw === undefined) return { applicable: false, reason: "no requirements.txt found at the repo root", files: [] };

    const newContent = `${raw.replace(/\s*$/, "")}\n${PYTHON_PYTEST_SPEC}\n`;
    return { applicable: true, files: [{ path: "requirements.txt", newContent }] };
  }

  if (ecosystem === "maven") {
    const coords = [...repo.mavenAllCoordinates];
    if (coords.some((coord) => MAVEN_TEST_MARKERS.some((marker) => coord.toLowerCase().includes(marker)))) {
      return { applicable: true, files: [] };
    }

    const isSpringBoot = coords.some((coord) => coord.toLowerCase().includes("spring-boot"));
    if (!isSpringBoot) {
      return {
        applicable: false,
        reason: "no JUnit/spring-boot-starter-test dependency found, and this isn't a Spring Boot project — safely wiring up a test runner (surefire/JUnit version) for an arbitrary Maven project isn't something this can guess correctly; add one manually",
        files: [],
      };
    }

    const pomRaw = await repo.readFile("pom.xml");
    if (pomRaw === undefined) return { applicable: false, reason: "no pom.xml found", files: [] };

    const insert = computeMavenTestStarterInsert(pomRaw);
    if (!insert.applicable) return { applicable: false, reason: insert.reason, files: [] };
    return { applicable: true, files: [{ path: "pom.xml", newContent: insert.newContent }] };
  }

  // dotnet, cargo, gradle, ios: detection-only for now (see nugetManifest.ts/
  // cargoManifest.ts/gradleManifest.ts/iosManifest.ts/detectEcosystems.ts) —
  // this branch deliberately declines rather than guess. Actually writing a
  // test here would need `dotnet restore`/`dotnet test`, `cargo test`,
  // `gradle test`, or `xcodebuild test` to run at fix time
  // (runTestSuite.ts), and Vercel's Node.js function runtime was already
  // confirmed live to lack `pip`/python entirely for this same feature —
  // all four are very likely the same story, unverified here, not worth
  // risking a confusing mid-fix failure on to find out (xcodebuild
  // specifically also just isn't available outside macOS at all).
  if (ecosystem === "cargo") {
    return { applicable: false, reason: "automatic test-writing isn't implemented for Rust yet — add a #[cfg(test)] module or a tests/ integration test manually", files: [] };
  }
  if (ecosystem === "gradle") {
    return { applicable: false, reason: "automatic test-writing isn't implemented for Gradle yet — add a JUnit/Kotest test class under src/test/java or src/test/kotlin manually", files: [] };
  }
  if (ecosystem === "ios") {
    return { applicable: false, reason: "automatic test-writing isn't implemented for iOS yet — add an XCTestCase subclass under your test target manually", files: [] };
  }
  return {
    applicable: false,
    reason: "automatic test-writing isn't implemented for .NET yet — add an xUnit/NUnit/MSTest test project manually",
    files: [],
  };
}

interface MavenInsertResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

/**
 * No explicit <version> — under spring-boot-starter-parent (already
 * confirmed present by the isSpringBoot check above), Spring Boot's own BOM
 * manages every spring-boot-starter-* artifact's version; pinning one here
 * would fight that instead of relying on it.
 */
function computeMavenTestStarterInsert(pomContent: string): MavenInsertResult {
  const match = /<dependencies>/.exec(pomContent);
  if (!match) {
    return { applicable: false, reason: "no <dependencies> block found in pom.xml — add spring-boot-starter-test manually", newContent: pomContent };
  }

  const insertAt = match.index + match[0].length;
  const block = "\n    <dependency>\n      <groupId>org.springframework.boot</groupId>\n      <artifactId>spring-boot-starter-test</artifactId>\n      <scope>test</scope>\n    </dependency>";
  const newContent = pomContent.slice(0, insertAt) + block + pomContent.slice(insertAt);
  return { applicable: true, newContent };
}
