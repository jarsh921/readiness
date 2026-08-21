import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { ciPipelineCheck } from "./ciPipeline.js";
import { createLocalRepoReader } from "../../repo/localRepoReader.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      // Minimal glob stand-in: match by exact basename against each pattern's basename shape.
      return Object.keys(files).filter((f) =>
        patterns.some((p) => {
          if (p.endsWith("*.yml") || p.endsWith("*.yaml")) return f.startsWith(p.split("*")[0]) && f.endsWith(p.slice(p.lastIndexOf(".")));
          return f === p;
        }),
      );
    },
    packageJson: {},
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates: new Set(),
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
  };
}

function realRepo(rootDir: string): RepoHandle {
  return {
    ...createLocalRepoReader(rootDir),
    rootDir,
    packageJson: {},
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates: new Set(),
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
  };
}

function baseInput(repo: RepoHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ["npm"] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("ciPipelineCheck", () => {
  it("flags when no CI config exists at all", async () => {
    const findings = await ciPipelineCheck.run(baseInput(fakeRepo({ "package.json": "{}" })));
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("reliability.missing-ci-pipeline:none");
    expect(findings[0].severity).toBe(6);
    // A real fix exists (addCiPipelineScaffold.ts) for this specific
    // variant, unlike the "found but no tests" case below.
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
  });

  it("returns [] when a CI config exists and mentions a test command", async () => {
    const findings = await ciPipelineCheck.run(
      baseInput(
        fakeRepo({
          ".github/workflows/ci.yml": "jobs:\n  build:\n    steps:\n      - run: npm test",
        }),
      ),
    );
    expect(findings).toEqual([]);
  });

  it("flags a lower-severity note when a CI config exists but doesn't mention tests", async () => {
    const findings = await ciPipelineCheck.run(
      baseInput(
        fakeRepo({
          ".github/workflows/ci.yml": "jobs:\n  deploy:\n    steps:\n      - run: vercel deploy --prod",
        }),
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("reliability.missing-ci-pipeline:no-tests-detected");
    expect(findings[0].severity).toBe(2);
    // No automated fix for this variant — editing an unknown existing CI
    // file safely isn't something a template can do.
    expect(findings[0].remediation.fixAvailable).toBe(false);
  });

  it("detects a GitLab CI config too", async () => {
    const findings = await ciPipelineCheck.run(baseInput(fakeRepo({ ".gitlab-ci.yml": "test:\n  script:\n    - pytest" })));
    expect(findings).toEqual([]);
  });

  it("recognizes cargo test as a test command", async () => {
    const findings = await ciPipelineCheck.run(
      baseInput(fakeRepo({ ".github/workflows/ci.yml": "jobs:\n  build:\n    steps:\n      - run: cargo test --locked" })),
    );
    expect(findings).toEqual([]);
  });
});

describe("ciPipelineCheck — monorepo git-root fallback (real disk)", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("finds a CI config at the git root when the scanned --repo is a member package with none of its own — regression: found live dogfooding this scanner against its own monorepo, where a real .github/workflows/ci.yml one level above apps/hosted was invisible to this check, which kept reporting 'no CI pipeline' regardless", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-check-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    await mkdir(join(dir, ".github", "workflows"), { recursive: true });
    await writeFile(join(dir, ".github", "workflows", "ci.yml"), "jobs:\n  npm:\n    steps:\n      - run: npm test", "utf-8");
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(join(memberDir, "package.json"), "{}", "utf-8");

    const findings = await ciPipelineCheck.run(baseInput(realRepo(memberDir)));

    expect(findings).toEqual([]);
  });

  it("still flags 'no CI pipeline' when none exists at the git root either", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-check-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(join(memberDir, "package.json"), "{}", "utf-8");

    const findings = await ciPipelineCheck.run(baseInput(realRepo(memberDir)));

    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("reliability.missing-ci-pipeline:none");
  });

  it("flags the no-tests-detected variant when the git-root CI config doesn't mention tests", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-check-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    await mkdir(join(dir, ".github", "workflows"), { recursive: true });
    await writeFile(join(dir, ".github", "workflows", "ci.yml"), "jobs:\n  deploy:\n    steps:\n      - run: vercel deploy --prod", "utf-8");
    const memberDir = join(dir, "apps", "hosted");
    await mkdir(memberDir, { recursive: true });
    await writeFile(join(memberDir, "package.json"), "{}", "utf-8");

    const findings = await ciPipelineCheck.run(baseInput(realRepo(memberDir)));

    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("reliability.missing-ci-pipeline:no-tests-detected");
  });
});
