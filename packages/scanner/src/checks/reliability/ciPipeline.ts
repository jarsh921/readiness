import type { Check, CheckInput, Finding } from "@readiness/core";

export const CI_CONFIG_GLOBS = [
  ".github/workflows/*.yml",
  ".github/workflows/*.yaml",
  ".gitlab-ci.yml",
  ".circleci/config.yml",
  "azure-pipelines.yml",
  "Jenkinsfile",
];

// Loose keyword check, not a real workflow parse — deliberately permissive
// (covers vitest/jest/pytest/mvn test/npm test) since the goal is only to
// avoid a false "no tests" claim against an unusually-named test step.
const TEST_KEYWORD = /\btest\b|vitest|jest|pytest|mvn\s+test|dotnet\s+test|cargo\s+test|gradlew?\s+test|xcodebuild\s+test|swift\s+test/i;

export const ciPipelineCheck: Check = {
  id: "reliability.missing-ci-pipeline",
  domain: "reliability",
  title: "no CI pipeline detected",
  description:
    "Checks for a CI config file (GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Jenkins) and, if found, a loose keyword check for whether it appears to run tests.",
  requires: ["repo"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const found = await repo.glob(CI_CONFIG_GLOBS);
    if (found.length === 0) return [noCiFinding()];

    let mentionsTests = false;
    for (const file of found) {
      const content = await repo.readFile(file);
      if (content && TEST_KEYWORD.test(content)) {
        mentionsTests = true;
        break;
      }
    }

    return mentionsTests ? [] : [ciWithoutTestsFinding(found)];
  },
};

function noCiFinding(): Finding {
  return {
    id: "reliability.missing-ci-pipeline:none",
    checkId: "reliability.missing-ci-pipeline",
    domain: "reliability",
    title: "no CI pipeline detected",
    detail:
      "No CI configuration (.github/workflows, .gitlab-ci.yml, .circleci/config.yml, azure-pipelines.yml, or a Jenkinsfile) was found in this repo. Without one, broken code has no automated gate before reaching production.",
    severity: 6,
    confidence: 0.9,
    applicability: 1,
    remediationTier: "green",
    remediation: {
      summary: "Adds a CI pipeline that runs your test suite on every push/PR.",
      fixAvailable: true,
      guidance:
        "Run with --fix --repo <path> (or use the hosted app's auto-fix PR) to scaffold a GitHub Actions workflow (.github/workflows/ci.yml) that installs dependencies and runs whichever of lint/typecheck/test/build scripts your project already has.",
    },
  };
}

function ciWithoutTestsFinding(files: string[]): Finding {
  return {
    id: "reliability.missing-ci-pipeline:no-tests-detected",
    checkId: "reliability.missing-ci-pipeline",
    domain: "reliability",
    title: "CI pipeline found, but doesn't appear to run tests",
    detail: `Found a CI config (${files.join(", ")}) but it doesn't obviously reference a test command. This is a keyword check, not a real workflow parse — verify manually if your test step is named unusually.`,
    severity: 2,
    confidence: 0.5,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Confirm your CI pipeline actually runs tests, not just a build/deploy step.",
      fixAvailable: false,
    },
  };
}
