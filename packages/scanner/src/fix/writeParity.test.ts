import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { globby } from "globby";
import type { Finding, RepoHandle } from "@readiness/core";
import { applyFixes } from "./index.js";
import { computeFixesForPR } from "./computeFixesForPR.js";

// Regression test for the addEnvExample.ts/addSentryScaffold.ts refactor
// (extracting computeEnvExampleInsertion/computeSentryScaffoldFiles as pure
// functions so computeFixesForPR could reuse them): proves the real
// disk-writing path (applyFixes, still used unchanged by the CLI and MCP
// server) and the new in-memory PR path (computeFixesForPR) produce
// byte-identical file content from identical findings + starting repo state.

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

function repoOverDir(dir: string): RepoHandle {
  return {
    rootDir: dir,
    async readFile(path: string) {
      try {
        return await readFile(join(dir, path), "utf-8");
      } catch {
        return undefined;
      }
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return globby(patterns, { cwd: dir, gitignore: false, dot: true });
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

describe("applyFixes (real disk) vs. computeFixesForPR (in-memory) write parity", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("produce byte-identical content for all fixable checks", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-fix-parity-"));
    await mkdir(join(dir, "app"), { recursive: true });
    await writeFile(join(dir, "next.config.js"), "module.exports = {};\n", "utf-8");
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "server.js"), "const app = require('express')();\napp.listen(3000);", "utf-8");

    const nextVariantFinding: Finding = {
      id: "functional.generic-error-page:next",
      checkId: "functional.generic-error-page",
      domain: "functional",
      title: "x",
      detail: "x",
      severity: 3,
      confidence: 0.6,
      applicability: 1,
      remediationTier: "green",
      remediation: { summary: "x", fixAvailable: true },
    };

    const findings = [
      finding("security.missing-headers"),
      finding("reliability.missing-error-boundary"),
      finding("security.exposed-secrets", "environment variable (e.g. API_KEY)"),
      finding("observability.no-error-monitoring"),
      finding("reliability.missing-ci-pipeline"),
      finding("reliability.missing-process-crash-handler"),
      nextVariantFinding,
    ];

    // Snapshot the pre-fix repo state before either path mutates disk.
    const preFixRepo = repoOverDir(dir);
    const { changedFiles } = await computeFixesForPR(findings, preFixRepo);

    await applyFixes(findings, { repoRoot: dir, dryRun: false });

    expect(changedFiles.length).toBeGreaterThan(0);
    for (const { path, newContent } of changedFiles) {
      const onDisk = await readFile(join(dir, path), "utf-8");
      expect(onDisk).toBe(newContent);
    }
  });

  it("produce byte-identical content for the Netlify _headers fallback (no next.config.js present)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-fix-parity-netlify-"));
    await mkdir(join(dir, "public"), { recursive: true });
    await writeFile(join(dir, "netlify.toml"), "[build]\n  command = \"npm run build\"\n", "utf-8");
    await writeFile(join(dir, "public", "favicon.ico"), "", "utf-8");

    const findings = [finding("security.missing-headers")];

    const preFixRepo = repoOverDir(dir);
    const { changedFiles } = await computeFixesForPR(findings, preFixRepo);

    await applyFixes(findings, { repoRoot: dir, dryRun: false });

    expect(changedFiles).toEqual([{ path: "public/_headers", newContent: expect.any(String) }]);
    const onDisk = await readFile(join(dir, "public", "_headers"), "utf-8");
    expect(onDisk).toBe(changedFiles[0].newContent);
  });

  it("produce byte-identical content for the Vercel vercel.json merge (no next.config.js or netlify.toml present)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-fix-parity-vercel-"));
    await writeFile(join(dir, "vercel.json"), JSON.stringify({ buildCommand: "npm run build" }), "utf-8");

    const findings = [finding("security.missing-headers")];

    const preFixRepo = repoOverDir(dir);
    const { changedFiles } = await computeFixesForPR(findings, preFixRepo);

    await applyFixes(findings, { repoRoot: dir, dryRun: false });

    expect(changedFiles).toEqual([{ path: "vercel.json", newContent: expect.any(String) }]);
    const onDisk = await readFile(join(dir, "vercel.json"), "utf-8");
    expect(onDisk).toBe(changedFiles[0].newContent);
  });
});
