import { describe, it, expect } from "vitest";
import micromatch from "micromatch";
import type { Finding, RepoHandle } from "@readiness/core";
import { computeFixesForPR } from "./computeFixesForPR.js";
import { ERROR_BOUNDARY_TEMPLATE } from "./addErrorBoundary.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "owner/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return micromatch(Object.keys(files), patterns, { dot: true });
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

function finding(checkId: string, summary = ""): Finding {
  return {
    id: `${checkId}:test`,
    checkId,
    domain: "security",
    title: "x",
    detail: "x",
    severity: 3,
    confidence: 1,
    applicability: 1,
    remediationTier: "green",
    remediation: { summary, fixAvailable: true },
  };
}

describe("computeFixesForPR", () => {
  it("computes a headers insertion for next.config.js", async () => {
    const repo = fakeRepo({ "next.config.js": "module.exports = {};\n" });
    const { fixResults, changedFiles } = await computeFixesForPR([finding("security.missing-headers")], repo);

    expect(fixResults).toEqual([{ checkId: "security.missing-headers", files: ["next.config.js"], applied: true, skipped: false }]);
    expect(changedFiles).toHaveLength(1);
    expect(changedFiles[0].path).toBe("next.config.js");
    expect(changedFiles[0].newContent).toContain("headers()");
  });

  it("skips the headers fix when no next.config file exists", async () => {
    const repo = fakeRepo({});
    const { fixResults, changedFiles } = await computeFixesForPR([finding("security.missing-headers")], repo);

    expect(fixResults[0]).toMatchObject({ applied: false, skipped: true });
    expect(changedFiles).toHaveLength(0);
  });

  it("targets src/app/error.tsx when a src/app dir is present", async () => {
    const repo = fakeRepo({ "src/app/page.tsx": "export default function Page() { return null; }" });
    const { changedFiles } = await computeFixesForPR([finding("reliability.missing-error-boundary")], repo);

    expect(changedFiles).toEqual([{ path: "src/app/error.tsx", newContent: ERROR_BOUNDARY_TEMPLATE }]);
  });

  it("falls back to app/error.tsx with no src/app dir", async () => {
    const repo = fakeRepo({ "app/page.tsx": "export default function Page() { return null; }" });
    const { changedFiles } = await computeFixesForPR([finding("reliability.missing-error-boundary")], repo);

    expect(changedFiles).toEqual([{ path: "app/error.tsx", newContent: ERROR_BOUNDARY_TEMPLATE }]);
  });

  it("skips the error boundary fix when it already exists", async () => {
    const repo = fakeRepo({ "app/error.tsx": "already here" });
    const { fixResults, changedFiles } = await computeFixesForPR([finding("reliability.missing-error-boundary")], repo);

    expect(fixResults[0]).toMatchObject({ applied: false, skipped: true, reason: "app/error.tsx already exists" });
    expect(changedFiles).toHaveLength(0);
  });

  it("scaffolds .env.example and .gitignore for exposed secrets", async () => {
    const repo = fakeRepo({});
    const secretFinding = finding("security.exposed-secrets", "Hardcoded value looks like an environment variable (e.g. STRIPE_SECRET_KEY).");
    const { fixResults, changedFiles } = await computeFixesForPR([secretFinding], repo);

    expect(fixResults[0]).toMatchObject({ applied: true, skipped: false, files: [".env.example", ".gitignore"] });
    const envExample = changedFiles.find((f) => f.path === ".env.example");
    const gitignore = changedFiles.find((f) => f.path === ".gitignore");
    expect(envExample?.newContent).toBe("STRIPE_SECRET_KEY=\n");
    expect(gitignore?.newContent).toBe(".env\n.env*.local\n");
  });

  it("skips the secrets fix when no env var name can be derived and nothing to add", async () => {
    const repo = fakeRepo({ ".gitignore": ".env\n" });
    const { fixResults, changedFiles } = await computeFixesForPR([finding("security.exposed-secrets", "no pattern match here")], repo);

    expect(fixResults[0]).toMatchObject({ applied: false, skipped: true });
    expect(changedFiles).toHaveLength(0);
  });

  it("scaffolds Sentry config files and a package.json dependency", async () => {
    const repo = fakeRepo({ "package.json": JSON.stringify({ name: "app" }) });
    const { fixResults, changedFiles } = await computeFixesForPR([finding("observability.no-error-monitoring")], repo);

    expect(fixResults[0]).toMatchObject({
      applied: true,
      skipped: false,
      files: ["sentry.client.config.ts", "sentry.server.config.ts", "sentry.edge.config.ts", "instrumentation.ts", "package.json"],
    });
    // No next.config in this fixture, so the withSentryConfig wrap can't
    // happen — that must be surfaced, not silently dropped.
    expect(fixResults[0].reason).toContain("next.config");
    const pkg = changedFiles.find((f) => f.path === "package.json");
    expect(JSON.parse(pkg!.newContent).dependencies["@sentry/nextjs"]).toBe("^8.0.0");
  });

  it("skips the Sentry fix when no supported ecosystem is present at all", async () => {
    const repo = fakeRepo({});
    const { fixResults, changedFiles } = await computeFixesForPR([finding("observability.no-error-monitoring")], repo);

    expect(fixResults[0]).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no supported ecosystem") });
    expect(changedFiles).toHaveLength(0);
  });

  it("scaffolds sentry-sdk + sentry_init.py for a pip-only project", async () => {
    const repo = fakeRepo({ "requirements.txt": "flask\n" });
    const { fixResults, changedFiles } = await computeFixesForPR([finding("observability.no-error-monitoring")], repo);

    expect(fixResults[0]).toMatchObject({ applied: true, skipped: false, files: ["requirements.txt", "sentry_init.py"] });
    expect(changedFiles.find((f) => f.path === "requirements.txt")?.newContent).toContain("sentry-sdk");
  });

  it("inserts the Sentry dependency into pom.xml's first <dependencies> block", async () => {
    const repo = fakeRepo({ "pom.xml": "<project>\n  <dependencies>\n  </dependencies>\n</project>\n" });
    const { fixResults, changedFiles } = await computeFixesForPR([finding("observability.no-error-monitoring")], repo);

    expect(fixResults[0]).toMatchObject({ applied: true, skipped: false, files: ["pom.xml"] });
    expect(changedFiles[0].newContent).toContain("io.sentry");
  });

  it("inserts the Sentry PackageReference into the sole .csproj's first <ItemGroup>", async () => {
    const repo = fakeRepo({ "MyApp.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n  </ItemGroup>\n</Project>\n' });
    const { fixResults, changedFiles } = await computeFixesForPR([finding("observability.no-error-monitoring")], repo);

    expect(fixResults[0]).toMatchObject({ applied: true, skipped: false, files: ["MyApp.csproj"] });
    expect(changedFiles[0].newContent).toContain("Sentry.AspNetCore");
  });

  it("declines the .csproj insert when multiple projects exist — same conservative posture as the real-disk CLI path", async () => {
    const repo = fakeRepo({
      "MyApp.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n  </ItemGroup>\n</Project>\n',
      "MyApp.Tests/MyApp.Tests.csproj": '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n  </ItemGroup>\n</Project>\n',
    });
    const { fixResults } = await computeFixesForPR([finding("observability.no-error-monitoring")], repo);

    expect(fixResults[0]).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(fixResults[0].reason).toContain("found 2 .csproj files");
  });

  it("computes all five fixes together when all five checkIds are present", async () => {
    const repo = fakeRepo({
      "next.config.js": "module.exports = {};\n",
      "app/page.tsx": "x",
      "package.json": JSON.stringify({ name: "app" }),
    });
    const findings = [
      finding("security.missing-headers"),
      finding("reliability.missing-error-boundary"),
      finding("security.exposed-secrets", "environment variable (e.g. API_KEY)"),
      finding("observability.no-error-monitoring"),
      finding("reliability.missing-ci-pipeline"),
    ];

    const { fixResults, changedFiles } = await computeFixesForPR(findings, repo);

    expect(fixResults).toHaveLength(5);
    expect(fixResults.every((r) => r.applied)).toBe(true);
    const paths = changedFiles.map((f) => f.path).sort();
    expect(paths).toEqual(
      [
        ".env.example",
        ".gitignore",
        "app/error.tsx",
        "next.config.js",
        "package.json",
        "sentry.client.config.ts",
        "sentry.server.config.ts",
        "sentry.edge.config.ts",
        "instrumentation.ts",
        ".github/workflows/ci.yml",
      ].sort(),
    );
    // next.config.js gets touched by both the headers fix and the Sentry
    // wrap — must compose into one entry with both changes, not two
    // competing entries where the second silently clobbers the first.
    const nextConfigEntries = changedFiles.filter((f) => f.path === "next.config.js");
    expect(nextConfigEntries).toHaveLength(1);
    expect(nextConfigEntries[0].newContent).toContain("headers()");
    expect(nextConfigEntries[0].newContent).toContain("withSentryConfig(");
  });

  describe("CI pipeline scaffold", () => {
    it("writes a workflow with an npm job, including only the scripts that exist", async () => {
      const repo = fakeRepo({
        "package.json": JSON.stringify({ name: "app", scripts: { test: "vitest run", build: "next build" } }),
        "package-lock.json": "{}",
      });
      const { fixResults, changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      expect(fixResults[0]).toMatchObject({ applied: true, skipped: false, files: [".github/workflows/ci.yml"] });
      const workflow = changedFiles.find((f) => f.path === ".github/workflows/ci.yml")!.newContent;
      expect(workflow).toContain("npm ci");
      expect(workflow).toContain("npm test");
      expect(workflow).toContain("npm run build");
      expect(workflow).not.toContain("npm run lint");
      expect(workflow).not.toContain("npm run typecheck");
    });

    it("uses npm install instead of npm ci when there's no lockfile", async () => {
      const repo = fakeRepo({ "package.json": JSON.stringify({ name: "app" }) });
      const { changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      expect(changedFiles[0].newContent).toContain("npm install");
      expect(changedFiles[0].newContent).not.toContain("npm ci");
    });

    it("adds a pip job with pytest when a discovered requirements file mentions it", async () => {
      const repo = fakeRepo({ "api/requirements.txt": "flask\npytest\n" });
      const { changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      const workflow = changedFiles[0].newContent;
      expect(workflow).toContain("pip install -r api/requirements.txt");
      expect(workflow).toContain("pytest");
    });

    it("adds a maven job pointing at the discovered pom.xml path", async () => {
      const repo = fakeRepo({ "backend/pom.xml": "<project></project>" });
      const { changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      expect(changedFiles[0].newContent).toContain("mvn -B -f backend/pom.xml test");
    });

    it("adds a dotnet job pointing at the discovered .csproj path when there's no .sln", async () => {
      const repo = fakeRepo({ "MyApp.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>' });
      const { changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      const workflow = changedFiles[0].newContent;
      expect(workflow).toContain("dotnet restore MyApp.csproj");
      expect(workflow).toContain("dotnet test MyApp.csproj --no-build");
    });

    it("prefers the .sln over an individual .csproj when both exist", async () => {
      const repo = fakeRepo({
        "MyApp.sln": "Microsoft Visual Studio Solution File",
        "MyApp.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>',
      });
      const { changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      expect(changedFiles[0].newContent).toContain("dotnet restore MyApp.sln");
      expect(changedFiles[0].newContent).not.toContain("MyApp.csproj");
    });

    it("skips when a CI config already exists, regardless of shape", async () => {
      const repo = fakeRepo({
        "package.json": JSON.stringify({ name: "app" }),
        ".github/workflows/deploy.yml": "jobs:\n  deploy:\n    steps: []",
      });
      const { fixResults, changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      expect(fixResults[0]).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("already exists") });
      expect(changedFiles).toHaveLength(0);
    });

    it("skips when no supported ecosystem is detected", async () => {
      const repo = fakeRepo({ "README.md": "hello" });
      const { fixResults, changedFiles } = await computeFixesForPR([finding("reliability.missing-ci-pipeline")], repo);

      expect(fixResults[0]).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no supported ecosystem") });
      expect(changedFiles).toHaveLength(0);
    });
  });

  describe("process crash handler", () => {
    it("appends the handler to the entry file found via package.json's main field", async () => {
      const repo = fakeRepo({
        "package.json": JSON.stringify({ main: "src/entry.js" }),
        "src/entry.js": "const app = require('express')();\napp.listen(3000);",
      });
      const { fixResults, changedFiles } = await computeFixesForPR([finding("reliability.missing-process-crash-handler")], repo);

      expect(fixResults[0]).toMatchObject({ applied: true, skipped: false, files: ["src/entry.js"] });
      expect(changedFiles[0].newContent).toContain("uncaughtException");
      expect(changedFiles[0].newContent).toContain("unhandledRejection");
    });

    it("falls back to a common candidate filename when main is missing", async () => {
      const repo = fakeRepo({ "package.json": "{}", "server.js": "const app = require('express')();" });
      const { changedFiles } = await computeFixesForPR([finding("reliability.missing-process-crash-handler")], repo);

      expect(changedFiles[0].path).toBe("server.js");
    });

    it("skips with a clear reason when no entry file can be found", async () => {
      const repo = fakeRepo({ "package.json": "{}" });
      const { fixResults, changedFiles } = await computeFixesForPR([finding("reliability.missing-process-crash-handler")], repo);

      expect(fixResults[0]).toMatchObject({ applied: false, skipped: true });
      expect(fixResults[0].reason).toContain("couldn't determine the server's entry file");
      expect(changedFiles).toHaveLength(0);
    });
  });

  describe("not-found page (generic-error-page, Next.js variant only)", () => {
    const nextVariantFinding: Finding = {
      id: "functional.generic-error-page:next",
      checkId: "functional.generic-error-page",
      domain: "functional",
      title: "No custom 404 page (app/not-found.tsx)",
      detail: "x",
      severity: 3,
      confidence: 0.6,
      applicability: 1,
      remediationTier: "green",
      remediation: { summary: "x", fixAvailable: true },
    };

    it("scaffolds src/app/not-found.tsx when a src/app dir is present", async () => {
      const repo = fakeRepo({ "src/app/page.tsx": "x" });
      const { fixResults, changedFiles } = await computeFixesForPR([nextVariantFinding], repo);

      expect(fixResults[0]).toMatchObject({ applied: true, skipped: false, files: ["src/app/not-found.tsx"] });
      expect(changedFiles[0].path).toBe("src/app/not-found.tsx");
    });

    it("falls back to app/not-found.tsx with no src/app dir", async () => {
      const repo = fakeRepo({ "app/page.tsx": "x" });
      const { changedFiles } = await computeFixesForPR([nextVariantFinding], repo);

      expect(changedFiles[0].path).toBe("app/not-found.tsx");
    });

    it("skips when not-found.tsx already exists", async () => {
      const repo = fakeRepo({ "app/not-found.tsx": "already here" });
      const { fixResults, changedFiles } = await computeFixesForPR([nextVariantFinding], repo);

      expect(fixResults[0]).toMatchObject({ applied: false, skipped: true, reason: "app/not-found.tsx already exists" });
      expect(changedFiles).toHaveLength(0);
    });

    it("does not attempt a fix for the plain (non-Next.js) generic-error-page finding variant", async () => {
      const repo = fakeRepo({ "app/page.tsx": "x" });
      const { fixResults, changedFiles } = await computeFixesForPR([finding("functional.generic-error-page")], repo);

      expect(fixResults).toHaveLength(0);
      expect(changedFiles).toHaveLength(0);
    });
  });
});
