import type { Check, CheckInput, Ecosystem, Finding, PassiveSignals, RepoHandle } from "@readiness/core";

// Presence/absence only — never a numeric "coverage %". A real percentage
// requires running the repo's own test suite with instrumentation
// (nyc/istanbul/c8/coverage.py/jacoco), which this tool doesn't do; making
// one up from file-count ratios would be a dishonest, unverifiable claim.
const ANY_TEST_GLOBS: Record<Ecosystem, string[]> = {
  npm: ["**/*.test.{js,jsx,ts,tsx,mjs,cjs}", "**/*.spec.{js,jsx,ts,tsx,mjs,cjs}", "**/__tests__/**/*.{js,jsx,ts,tsx}"],
  pip: ["**/test_*.py", "**/*_test.py", "**/tests/**/*.py"],
  maven: ["**/src/test/java/**/*.java"],
};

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
};

export const missingTestCoverageCheck: Check = {
  id: "functional.missing-test-coverage",
  domain: "functional",
  title: "Missing automated tests",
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
      const found = await repo.glob(ANY_TEST_GLOBS[ecosystem]);
      if (found.length === 0) {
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
        const deps = allDependencyNames(repo.packageJson);
        const hasE2e = NPM_E2E_DEPS.some((dep) => deps.has(dep));
        if (!hasE2e) findings.push(noE2eFinding());
      }
    }

    return findings;
  },
};

async function hasNpmUi(repo: RepoHandle, detectedFramework: PassiveSignals["detectedFramework"]): Promise<boolean> {
  if (detectedFramework === "next") return true;

  const deps = allDependencyNames(repo.packageJson);
  if (NPM_UI_DEPS.some((dep) => deps.has(dep))) return true;

  const htmlFiles = await repo.glob(["index.html", "public/index.html"]);
  return htmlFiles.length > 0;
}

function allDependencyNames(packageJson: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object") {
      for (const name of Object.keys(deps as Record<string, unknown>)) names.add(name);
    }
  }
  return names;
}

function noTestsFinding(ecosystem: Ecosystem): Finding {
  return {
    id: `functional.missing-test-coverage:no-tests:${ecosystem}`,
    checkId: "functional.missing-test-coverage",
    domain: "functional",
    title: "No automated tests found",
    detail: `No test files matching common ${ecosystem} conventions were found in this repo.`,
    severity: 4,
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
    title: "No browser/e2e automation tests found",
    detail:
      "No test-automation framework (Playwright, Cypress, Puppeteer, Selenium, WebdriverIO) was found as a dependency, but this looks like a UI app worth testing end-to-end.",
    severity: 2,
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
