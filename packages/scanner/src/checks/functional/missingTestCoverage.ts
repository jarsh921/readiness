import type { Check, CheckInput, Ecosystem, Finding, PassiveSignals, RepoHandle } from "@readiness/core";
import { allDependencyNames } from "../../repo/allDependencyNames.js";

// Presence/absence only — never a numeric "coverage %". A real percentage
// requires running the repo's own test suite with instrumentation
// (nyc/istanbul/c8/coverage.py/jacoco), which this tool doesn't do; making
// one up from file-count ratios would be a dishonest, unverifiable claim.
// cargo deliberately has no entry here — its dominant unit-test convention
// is an inline `#[cfg(test)] mod tests { ... }` block in the SAME file as
// the code under test, invisible to filename globbing the way every other
// ecosystem's convention is glob-visible. See CARGO_TEST_GLOB (integration
// tests only) and hasCargoTests below for its own two-step check.
const ANY_TEST_GLOBS: Record<Exclude<Ecosystem, "cargo">, string[]> = {
  npm: ["**/*.test.{js,jsx,ts,tsx,mjs,cjs}", "**/*.spec.{js,jsx,ts,tsx,mjs,cjs}", "**/__tests__/**/*.{js,jsx,ts,tsx}"],
  pip: ["**/test_*.py", "**/*_test.py", "**/tests/**/*.py"],
  maven: ["**/src/test/java/**/*.java"],
  // xUnit/NUnit/MSTest all follow the same *Tests.cs/*Test.cs file-naming
  // convention (a separate *.Tests.csproj project, not a src/test/ directory
  // split the way Maven does it) — a naming check, not a framework-specific
  // one, same "presence by convention" posture as the other three.
  dotnet: ["**/*Tests.cs", "**/*Test.cs"],
  // JUnit/Kotest's src/test/{java,kotlin} split, same convention Maven's
  // src/test/java follows — Android's src/androidTest split (on-device
  // instrumented tests) is a distinct, non-substitutable test type from
  // src/test's local/unit tests, so it's included as an alternative, not a
  // replacement.
  gradle: ["**/src/test/{java,kotlin}/**/*.{java,kt}", "**/src/androidTest/{java,kotlin}/**/*.{java,kt}"],
  // XCTest's own naming convention: a *Tests.swift file under an
  // Xcode-generated *Tests/ target (unit tests) or *UITests.swift under a
  // *UITests/ target (on-device UI tests) — same "presence by naming
  // convention" posture as dotnet's *Tests.cs, and the same
  // distinct-not-substitutable relationship as Gradle's src/test vs.
  // src/androidTest above.
  ios: ["**/*Tests.swift", "**/*UITests.swift"],
};

// Integration tests (tests/*.rs, each compiled as its own crate) ARE
// glob-visible — checked first since it's cheap, before falling back to
// content-scanning every .rs file for an inline #[cfg(test)]/#[test].
const CARGO_INTEGRATION_TEST_GLOB = ["**/tests/**/*.rs"];
const CARGO_TEST_ATTRIBUTE = /#\[cfg\(test\)\]|#\[test\]/;

// e2e is detected by dependency presence, not file globs — an e2e spec
// file is naming-indistinguishable from a unit spec under the same
// *.spec.ts convention, but nobody adds these without intending browser
// automation.
const NPM_E2E_DEPS = ["@playwright/test", "playwright", "cypress", "puppeteer", "selenium-webdriver", "webdriverio"];
const NPM_UI_DEPS = ["react", "vue", "svelte", "@angular/core", "solid-js", "preact"];

const NO_TESTS_GUIDANCE: Record<Ecosystem, string> = {
  npm: "Add *.test.ts files alongside your source using vitest or jest (a common devDependency); start with the highest-risk business logic, not 100% coverage.",
  pip: "Add test_*.py files using pytest; start with the highest-risk business logic, not 100% coverage.",
  maven: "Add tests under src/test/java using JUnit — spring-boot-starter-test (if already a dependency) already bundles JUnit, Mockito, and MockMvc for this.",
  dotnet: "Add a *.Tests project (dotnet new xunit) with *Tests.cs files using xUnit, NUnit, or MSTest; start with the highest-risk business logic, not 100% coverage.",
  cargo: "Add a #[cfg(test)] mod tests block alongside the code it covers, or a tests/*.rs integration test for the crate's public API; start with the highest-risk business logic, not 100% coverage.",
  gradle: "Add JUnit/Kotest test classes under src/test/java or src/test/kotlin; start with the highest-risk business logic, not 100% coverage.",
  ios: "Add XCTestCase subclasses (named <ClassUnderTest>Tests.swift) under your app's test target; start with the highest-risk business logic, not 100% coverage.",
};

export const missingTestCoverageCheck: Check = {
  id: "functional.missing-test-coverage",
  domain: "functional",
  title: "missing automated tests",
  description:
    "Checks for the presence of unit/integration tests (by conventional file naming) and browser/e2e automation tests (by test-framework dependency), per detected ecosystem. Static presence/absence only, never a numeric coverage score. UI detection for the e2e check is npm-only — Python/Maven UI frameworks (Django templates, Thymeleaf, etc.) aren't detected in this pass.",
  requires: ["repo"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;
    const ecosystems = input.ctx.passiveSignals.detectedEcosystems;

    const findings: Finding[] = [];
    const untestedEcosystems = new Set<Ecosystem>();

    for (const ecosystem of ecosystems) {
      const found = ecosystem === "cargo" ? await hasCargoTests(repo) : (await repo.glob(ANY_TEST_GLOBS[ecosystem])).length > 0;
      if (!found) {
        untestedEcosystems.add(ecosystem);
        findings.push(noTestsFinding(ecosystem));
      }
    }

    // Only check for e2e tooling when npm tests already exist — if there
    // are zero tests at all, that's already covered above, and a second
    // finding just repeating "you have no tests" would be redundant noise.
    if (ecosystems.includes("npm") && !untestedEcosystems.has("npm")) {
      const hasUi = await hasNpmUi(repo, input.ctx.passiveSignals.detectedFramework);
      if (hasUi) {
        const deps = await allDependencyNames(repo);
        const hasE2e = NPM_E2E_DEPS.some((dep) => deps.has(dep));
        if (!hasE2e) findings.push(noE2eFinding());
      }
    }

    return findings;
  },
};

async function hasNpmUi(repo: RepoHandle, detectedFramework: PassiveSignals["detectedFramework"]): Promise<boolean> {
  if (detectedFramework === "next") return true;

  const deps = await allDependencyNames(repo);
  if (NPM_UI_DEPS.some((dep) => deps.has(dep))) return true;

  // "**/" prefixed (which already covers a nested public/index.html too)
  // so this still finds the entry HTML when someone zips/selects a whole
  // monorepo instead of the specific app directory.
  const htmlFiles = await repo.glob(["**/index.html"]);
  return htmlFiles.length > 0;
}

/**
 * Integration tests (tests/*.rs) are checked first via a cheap glob. Only
 * if none exist does this fall back to reading every *.rs file looking for
 * an inline #[cfg(test)]/#[test] — short-circuits on the first match so a
 * large crate with tests near the top doesn't pay for reading its entire
 * source tree.
 */
async function hasCargoTests(repo: RepoHandle): Promise<boolean> {
  const integrationTests = await repo.glob(CARGO_INTEGRATION_TEST_GLOB);
  if (integrationTests.length > 0) return true;

  const rustFiles = await repo.glob(["**/*.rs"]);
  for (const relPath of rustFiles) {
    const content = await repo.readFile(relPath);
    if (content && CARGO_TEST_ATTRIBUTE.test(content)) return true;
  }
  return false;
}

function noTestsFinding(ecosystem: Ecosystem): Finding {
  return {
    id: `functional.missing-test-coverage:no-tests:${ecosystem}`,
    checkId: "functional.missing-test-coverage",
    domain: "functional",
    title: "no automated tests found",
    detail: `No test files matching common ${ecosystem} conventions were found in this repo.`,
    severity: 8,
    confidence: 0.85,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Add a unit/integration test suite.",
      fixAvailable: false,
      guidance: NO_TESTS_GUIDANCE[ecosystem],
    },
  };
}

function noE2eFinding(): Finding {
  return {
    id: "functional.missing-test-coverage:no-e2e:npm",
    checkId: "functional.missing-test-coverage",
    domain: "functional",
    title: "no browser/e2e automation tests found",
    detail:
      "No test-automation framework (Playwright, Cypress, Puppeteer, Selenium, WebdriverIO) was found as a dependency, but this looks like a UI app worth testing end-to-end.",
    severity: 4,
    confidence: 0.85,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Add browser-automation tests covering your critical user flows.",
      fixAvailable: false,
      guidance:
        "Writing a full Playwright/Cypress suite is real effort — if you want a lower-effort starting point, run with --agent-test to have an LLM agent plan and click through a few real user flows on a local build of the repo (requires --repo and ANTHROPIC_API_KEY) as a stopgap before investing in a maintained e2e suite.",
    },
  };
}
