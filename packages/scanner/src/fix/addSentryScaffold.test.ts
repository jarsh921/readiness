import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySentryScaffoldFix, CLIENT_CONFIG, SERVER_CONFIG, SENTRY_VERSION } from "./addSentryScaffold.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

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

  it("scaffolds both config files and adds the dependency from scratch", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({
      applied: true,
      skipped: false,
      files: ["sentry.client.config.ts", "sentry.server.config.ts", "package.json"],
    });
    expect(await readFile(join(dir, "sentry.client.config.ts"), "utf-8")).toBe(CLIENT_CONFIG);
    expect(await readFile(join(dir, "sentry.server.config.ts"), "utf-8")).toBe(SERVER_CONFIG);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf-8"));
    expect(pkg.dependencies["@sentry/nextjs"]).toBe(SENTRY_VERSION);
  });

  it("only writes the missing config file when one already exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "@sentry/nextjs": "^8.0.0" } }), "utf-8");
    await writeFile(join(dir, "sentry.client.config.ts"), "already here", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["sentry.server.config.ts"]);
    expect(await readFile(join(dir, "sentry.client.config.ts"), "utf-8")).toBe("already here");
    expect(await readFile(join(dir, "sentry.server.config.ts"), "utf-8")).toBe(SERVER_CONFIG);
  });

  it("skips the package.json write when the dependency is already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    const original = JSON.stringify({ name: "app", dependencies: { "@sentry/nextjs": "^8.0.0" } });
    await writeFile(join(dir, "package.json"), original, "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).not.toContain("package.json");
    expect(await readFile(join(dir, "package.json"), "utf-8")).toBe(original);
  });

  it("skips entirely when everything's already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "@sentry/nextjs": "^8.0.0" } }), "utf-8");
    await writeFile(join(dir, "sentry.client.config.ts"), CLIENT_CONFIG, "utf-8");
    await writeFile(join(dir, "sentry.server.config.ts"), SERVER_CONFIG, "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [], reason: "Sentry config/dependency already present" });
  });

  it("does not write to disk in dry-run mode", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.files).toEqual(["sentry.client.config.ts", "sentry.server.config.ts", "package.json"]);
    expect(await exists(join(dir, "sentry.client.config.ts"))).toBe(false);
    expect(await exists(join(dir, "sentry.server.config.ts"))).toBe(false);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf-8"));
    expect(pkg.dependencies).toBeUndefined();
  });
});
