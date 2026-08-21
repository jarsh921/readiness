import { readdir, readFile as fsReadFile } from "node:fs/promises";
import { join } from "node:path";
import type { Check, CheckInput, Finding } from "@readiness/core";
import { findGitRoot } from "../../util/findGitRoot.js";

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

    let found = await repo.glob(CI_CONFIG_GLOBS);
    let readContent = (file: string) => repo.readFile(file);

    // GitHub Actions only ever discovers workflows under the git ROOT's
    // own .github/workflows/ — repo.glob() is scoped to repo.rootDir, so a
    // monorepo scan (--repo pointed at a member package like apps/hosted)
    // misses a real CI config that lives one or more directories up.
    // Found live dogfooding this scanner against its own monorepo: a real,
    // just-added .github/workflows/ci.yml at the true git root was
    // invisible to this check, which kept reporting "no CI pipeline"
    // regardless. Raw fs, not repo.glob/readFile, since both are scoped to
    // repo.rootDir and can't reach outside it.
    if (found.length === 0) {
      const gitRoot = await findGitRoot(repo.rootDir);
      if (gitRoot && gitRoot !== repo.rootDir) {
        const atGitRoot = await findCiConfigAtGitRoot(gitRoot);
        if (atGitRoot.length > 0) {
          found = atGitRoot;
          readContent = (file: string) => fsReadFile(join(gitRoot, file), "utf-8").catch(() => undefined);
        }
      }
    }
    if (found.length === 0) return [noCiFinding()];

    let mentionsTests = false;
    for (const file of found) {
      const content = await readContent(file);
      if (content && TEST_KEYWORD.test(content)) {
        mentionsTests = true;
        break;
      }
    }

    return mentionsTests ? [] : [ciWithoutTestsFinding(found)];
  },
};

// Raw-fs equivalent of CI_CONFIG_GLOBS's wildcard/static entries — used
// only for the git-root fallback above, where repo.glob() can't reach.
async function findCiConfigAtGitRoot(gitRoot: string): Promise<string[]> {
  const found: string[] = [];

  try {
    const entries = await readdir(join(gitRoot, ".github", "workflows"));
    for (const name of entries) {
      if (name.endsWith(".yml") || name.endsWith(".yaml")) found.push(join(".github", "workflows", name).split("\\").join("/"));
    }
  } catch {
    // no .github/workflows directory — fine, other CI providers checked below
  }

  for (const staticPath of CI_CONFIG_GLOBS.filter((g) => !g.includes("*"))) {
    const exists = await fsReadFile(join(gitRoot, staticPath), "utf-8")
      .then(() => true)
      .catch(() => false);
    if (exists) found.push(staticPath);
  }

  return found;
}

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
