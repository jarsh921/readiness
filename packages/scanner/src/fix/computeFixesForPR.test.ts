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

  it("skips the Sentry fix when there's no package.json", async () => {
    const repo = fakeRepo({});
    const { fixResults, changedFiles } = await computeFixesForPR([finding("observability.no-error-monitoring")], repo);

    expect(fixResults[0]).toMatchObject({ applied: false, skipped: true, reason: expect.stringContaining("no package.json") });
    expect(changedFiles).toHaveLength(0);
  });

  it("computes all four fixes together when all four checkIds are present", async () => {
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
    ];

    const { fixResults, changedFiles } = await computeFixesForPR(findings, repo);

    expect(fixResults).toHaveLength(4);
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
});
