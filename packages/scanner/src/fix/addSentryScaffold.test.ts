import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySentryScaffoldFix, CLIENT_CONFIG, SERVER_CONFIG, EDGE_CONFIG, INSTRUMENTATION_CONFIG, SENTRY_VERSION } from "./addSentryScaffold.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const ALL_SCAFFOLD_FILES = ["sentry.client.config.ts", "sentry.server.config.ts", "sentry.edge.config.ts", "instrumentation.ts", "package.json"];

describe("applySentryScaffoldFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("skips with a reason when there's no package.json", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(result.reason).toContain("no package.json");
  });

  it("scaffolds all config files and adds the dependency from scratch (no next.config present)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.applied).toBe(true);
    expect(result.files).toEqual(ALL_SCAFFOLD_FILES);
    // No next.config in this fixture, so the wrap can't happen — that must
    // be surfaced, not silently dropped, since client-side capture won't
    // work without it.
    expect(result.reason).toContain("next.config");
    expect(await readFile(join(dir, "sentry.client.config.ts"), "utf-8")).toBe(CLIENT_CONFIG);
    expect(await readFile(join(dir, "sentry.server.config.ts"), "utf-8")).toBe(SERVER_CONFIG);
    expect(await readFile(join(dir, "sentry.edge.config.ts"), "utf-8")).toBe(EDGE_CONFIG);
    expect(await readFile(join(dir, "instrumentation.ts"), "utf-8")).toBe(INSTRUMENTATION_CONFIG);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf-8"));
    expect(pkg.dependencies["@sentry/nextjs"]).toBe(SENTRY_VERSION);
  });

  it("wraps an ESM next.config.mjs that default-exports a bare identifier", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {\n  reactStrictMode: true,\n};\n\nexport default nextConfig;\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toContain("next.config.mjs");
    expect(result.reason).toBeUndefined(); // fully applied this time, nothing to warn about
    const newConfig = await readFile(join(dir, "next.config.mjs"), "utf-8");
    expect(newConfig).toContain('import { withSentryConfig } from "@sentry/nextjs";');
    expect(newConfig).toContain("export default withSentryConfig(nextConfig);");
  });

  it("wraps a CJS next.config.js that default-exports an inline object literal", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.js"), "module.exports = {\n  reactStrictMode: true,\n};\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toContain("next.config.js");
    const newConfig = await readFile(join(dir, "next.config.js"), "utf-8");
    expect(newConfig).toContain('const { withSentryConfig } = require("@sentry/nextjs");');
    expect(newConfig).toContain("module.exports = withSentryConfig({\n  reactStrictMode: true,\n});");
  });

  it("skips the next.config wrap (but still writes everything else) when the export is already wrapped in another function call", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {};\nexport default withBundleAnalyzer(nextConfig);\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).not.toContain("next.config.mjs");
    expect(result.reason).toContain("already wrapped in another function call");
    const unchanged = await readFile(join(dir, "next.config.mjs"), "utf-8");
    expect(unchanged).toBe("const nextConfig = {};\nexport default withBundleAnalyzer(nextConfig);\n");
    // The rest of the scaffold should still have gone through.
    expect(result.files).toContain("sentry.client.config.ts");
  });

  it("skips the next.config wrap when withSentryConfig is already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    const original = "const nextConfig = {};\nexport default withSentryConfig(nextConfig);\n";
    await writeFile(join(dir, "next.config.mjs"), original, "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).not.toContain("next.config.mjs");
    expect(await readFile(join(dir, "next.config.mjs"), "utf-8")).toBe(original);
  });

  it("only writes the missing pieces when some scaffold files already exist", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "@sentry/nextjs": "^8.0.0" } }), "utf-8");
    await writeFile(join(dir, "sentry.client.config.ts"), "already here", "utf-8");
    await writeFile(join(dir, "instrumentation.ts"), "// custom instrumentation, untouched", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["sentry.server.config.ts", "sentry.edge.config.ts"]);
    expect(await readFile(join(dir, "sentry.client.config.ts"), "utf-8")).toBe("already here");
    expect(await readFile(join(dir, "instrumentation.ts"), "utf-8")).toBe("// custom instrumentation, untouched");
    expect(await readFile(join(dir, "sentry.server.config.ts"), "utf-8")).toBe(SERVER_CONFIG);
  });

  it("skips entirely when everything's already present, including the next.config wrap", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "@sentry/nextjs": "^8.0.0" } }), "utf-8");
    await writeFile(join(dir, "sentry.client.config.ts"), CLIENT_CONFIG, "utf-8");
    await writeFile(join(dir, "sentry.server.config.ts"), SERVER_CONFIG, "utf-8");
    await writeFile(join(dir, "sentry.edge.config.ts"), EDGE_CONFIG, "utf-8");
    await writeFile(join(dir, "instrumentation.ts"), INSTRUMENTATION_CONFIG, "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {};\nexport default withSentryConfig(nextConfig);\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [], reason: "Sentry config/dependency already present" });
  });

  it("does not write to disk in dry-run mode", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {};\nexport default nextConfig;\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.files).toEqual([...ALL_SCAFFOLD_FILES, "next.config.mjs"]);
    expect(await exists(join(dir, "sentry.client.config.ts"))).toBe(false);
    expect(await exists(join(dir, "instrumentation.ts"))).toBe(false);
    expect(await readFile(join(dir, "next.config.mjs"), "utf-8")).toBe("const nextConfig = {};\nexport default nextConfig;\n");
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf-8"));
    expect(pkg.dependencies).toBeUndefined();
  });
});
