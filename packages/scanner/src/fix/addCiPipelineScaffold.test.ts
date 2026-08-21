import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyCiPipelineFix, computeCiWorkflowFile } from "./addCiPipelineScaffold.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("computeCiWorkflowFile (pure)", () => {
  it("returns undefined when no ecosystem is detected", () => {
    expect(computeCiWorkflowFile({ hasNpm: false, hasNpmLockfile: false, npmScripts: {}, pipHasPytest: false })).toBeUndefined();
  });

  it("builds an npm job with only the scripts that exist", () => {
    const workflow = computeCiWorkflowFile({
      hasNpm: true,
      hasNpmLockfile: true,
      npmScripts: { lint: "eslint .", test: "vitest run" },
      pipHasPytest: false,
    });

    expect(workflow?.path).toBe(".github/workflows/ci.yml");
    expect(workflow?.content).toContain("npm ci");
    expect(workflow?.content).toContain("npm run lint");
    expect(workflow?.content).toContain("npm test");
    expect(workflow?.content).not.toContain("npm run typecheck");
    expect(workflow?.content).not.toContain("npm run build");
  });

  it("still writes a job with just install when scripts is empty", () => {
    const workflow = computeCiWorkflowFile({ hasNpm: true, hasNpmLockfile: false, npmScripts: {}, pipHasPytest: false });
    expect(workflow?.content).toContain("npm install");
  });

  it("builds a pip job at the discovered requirements path, with pytest only when detected", () => {
    const withPytest = computeCiWorkflowFile({
      hasNpm: false,
      hasNpmLockfile: false,
      npmScripts: {},
      requirementsPath: "api/requirements.txt",
      pipHasPytest: true,
    });
    expect(withPytest?.content).toContain("pip install -r api/requirements.txt");
    expect(withPytest?.content).toContain("pytest");

    const withoutPytest = computeCiWorkflowFile({
      hasNpm: false,
      hasNpmLockfile: false,
      npmScripts: {},
      requirementsPath: "requirements.txt",
      pipHasPytest: false,
    });
    expect(withoutPytest?.content).not.toContain("pytest");
  });

  it("builds a maven job pointing at the discovered pom.xml path", () => {
    const workflow = computeCiWorkflowFile({ hasNpm: false, hasNpmLockfile: false, npmScripts: {}, pipHasPytest: false, pomPath: "backend/pom.xml" });
    expect(workflow?.content).toContain("mvn -B -f backend/pom.xml test");
  });

  it("builds a dotnet job pointing at the discovered project/solution path", () => {
    const workflow = computeCiWorkflowFile({ hasNpm: false, hasNpmLockfile: false, npmScripts: {}, pipHasPytest: false, dotnetProjectPath: "MyApp.sln" });
    expect(workflow?.content).toContain("dotnet restore MyApp.sln");
    expect(workflow?.content).toContain("dotnet build MyApp.sln --no-restore");
    expect(workflow?.content).toContain("dotnet test MyApp.sln --no-build");
  });

  it("builds a cargo job pointing at the discovered Cargo.toml path", () => {
    const workflow = computeCiWorkflowFile({ hasNpm: false, hasNpmLockfile: false, npmScripts: {}, pipHasPytest: false, cargoTomlPath: "Cargo.toml" });
    expect(workflow?.content).toContain("cargo build --locked --manifest-path Cargo.toml");
    expect(workflow?.content).toContain("cargo test --locked --manifest-path Cargo.toml");
  });

  it("builds one job per detected ecosystem in a single workflow", () => {
    const workflow = computeCiWorkflowFile({
      hasNpm: true,
      hasNpmLockfile: true,
      npmScripts: { test: "jest" },
      requirementsPath: "requirements.txt",
      pipHasPytest: true,
      pomPath: "pom.xml",
      dotnetProjectPath: "MyApp.csproj",
      cargoTomlPath: "Cargo.toml",
    });
    expect(workflow?.content).toContain("npm:");
    expect(workflow?.content).toContain("python:");
    expect(workflow?.content).toContain("maven:");
    expect(workflow?.content).toContain("dotnet:");
    expect(workflow?.content).toContain("cargo:");
  });
});

describe("applyCiPipelineFix (real disk)", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("scaffolds .github/workflows/ci.yml for an npm project with no lockfile", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", scripts: { test: "vitest run" } }), "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: [".github/workflows/ci.yml"] });
    const content = await readFile(join(dir, ".github", "workflows", "ci.yml"), "utf-8");
    expect(content).toContain("npm install");
    expect(content).toContain("npm test");
  });

  it("skips when a CI config already exists under .github/workflows", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await mkdir(join(dir, ".github", "workflows"), { recursive: true });
    await writeFile(join(dir, ".github", "workflows", "deploy.yml"), "jobs: {}", "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true });
    expect(result.reason).toContain("already exists");
  });

  it("skips when a non-GitHub-Actions CI config already exists (e.g. .gitlab-ci.yml)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, ".gitlab-ci.yml"), "test:\n  script: [npm test]", "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true });
    expect(await exists(join(dir, ".github", "workflows", "ci.yml"))).toBe(false);
  });

  it("skips when no supported ecosystem is present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await writeFile(join(dir, "README.md"), "hello", "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true });
    expect(result.reason).toContain("no supported ecosystem");
  });

  it("finds a nested requirements.txt and detects pytest", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await mkdir(join(dir, "api"), { recursive: true });
    await writeFile(join(dir, "api", "requirements.txt"), "flask\npytest\n", "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    expect(result.applied).toBe(true);
    const content = await readFile(join(dir, ".github", "workflows", "ci.yml"), "utf-8");
    expect(content).toContain("pip install -r api/requirements.txt");
    expect(content).toContain("pytest");
  });

  it("finds a Cargo.toml and scaffolds a cargo job", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await writeFile(join(dir, "Cargo.toml"), '[package]\nname = "app"\n', "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    expect(result.applied).toBe(true);
    const content = await readFile(join(dir, ".github", "workflows", "ci.yml"), "utf-8");
    expect(content).toContain("cargo build --locked --manifest-path Cargo.toml");
    expect(content).toContain("cargo test --locked --manifest-path Cargo.toml");
  });

  it("skips node_modules and other build-output dirs while searching for a nested manifest", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await mkdir(join(dir, "node_modules", "some-pkg"), { recursive: true });
    await writeFile(join(dir, "node_modules", "some-pkg", "requirements.txt"), "should-not-be-found", "utf-8");
    await mkdir(join(dir, "api"), { recursive: true });
    await writeFile(join(dir, "api", "requirements.txt"), "flask\n", "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    const content = await readFile(join(dir, ".github", "workflows", "ci.yml"), "utf-8");
    expect(content).toContain("pip install -r api/requirements.txt");
    expect(content).not.toContain("node_modules");
    expect(result.applied).toBe(true);
  });

  it("does not write to disk in dry-run mode", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.files).toEqual([".github/workflows/ci.yml"]);
    expect(await exists(join(dir, ".github", "workflows", "ci.yml"))).toBe(false);
  });

  it("writes the workflow at the git root, not the scanned subdirectory, when --repo points at a monorepo package — regression: found live dogfooding this scanner against its own monorepo, where the workflow landed at apps/hosted/.github/workflows/ci.yml, a path GitHub Actions never reads at all since the real git root is one level up", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await mkdir(join(dir, ".git"), { recursive: true }); // marks `dir` as the git root
    const pkgDir = join(dir, "apps", "hosted");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(join(pkgDir, "package.json"), JSON.stringify({ name: "hosted", scripts: { build: "next build" } }), "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: pkgDir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: [".github/workflows/ci.yml"] });
    // Written at the git root, not inside apps/hosted.
    expect(await exists(join(pkgDir, ".github", "workflows", "ci.yml"))).toBe(false);
    const content = await readFile(join(dir, ".github", "workflows", "ci.yml"), "utf-8");
    expect(content).toContain("working-directory: apps/hosted");
    expect(content).toContain("npm run build");
  });

  it("checks for an existing CI config at the git root, not the scanned subdirectory", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    await mkdir(join(dir, ".github", "workflows"), { recursive: true });
    await writeFile(join(dir, ".github", "workflows", "deploy.yml"), "jobs: {}", "utf-8");
    const pkgDir = join(dir, "apps", "hosted");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(join(pkgDir, "package.json"), JSON.stringify({ name: "hosted" }), "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: pkgDir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true });
    expect(result.reason).toContain("already exists");
  });

  it("does not add a working-directory default when the scanned directory IS the git root", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-ci-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", scripts: { test: "vitest run" } }), "utf-8");

    const result = await applyCiPipelineFix({ repoRoot: dir, dryRun: false });

    expect(result.applied).toBe(true);
    const content = await readFile(join(dir, ".github", "workflows", "ci.yml"), "utf-8");
    expect(content).not.toContain("working-directory");
  });
});
