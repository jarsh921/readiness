import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Finding } from "@readiness/core";
import { applyEnvExampleFix } from "./addEnvExample.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function secretFinding(varName: string): Finding {
  return {
    id: `security.exposed-secrets:${varName}`,
    checkId: "security.exposed-secrets",
    domain: "security",
    title: "Hardcoded secret",
    detail: "x",
    severity: 4,
    confidence: 1,
    applicability: 1,
    remediationTier: "green",
    remediation: { summary: `Hardcoded value looks like an environment variable (e.g. ${varName}).`, fixAvailable: true },
  };
}

describe("applyEnvExampleFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("scaffolds .env.example and .gitignore from scratch", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-envexample-"));

    const result = await applyEnvExampleFix({ repoRoot: dir, dryRun: false }, [secretFinding("STRIPE_SECRET_KEY")]);

    expect(result).toMatchObject({ checkId: "security.exposed-secrets", files: [".env.example", ".gitignore"], applied: true, skipped: false });
    expect(await readFile(join(dir, ".env.example"), "utf-8")).toBe("STRIPE_SECRET_KEY=\n");
    expect(await readFile(join(dir, ".gitignore"), "utf-8")).toBe(".env\n.env*.local\n");
  });

  it("preserves existing .env.example content and only appends new, deduped var names", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-envexample-"));
    await writeFile(join(dir, ".env.example"), "EXISTING_VAR=\n", "utf-8");

    const result = await applyEnvExampleFix({ repoRoot: dir, dryRun: false }, [
      secretFinding("STRIPE_SECRET_KEY"),
      secretFinding("STRIPE_SECRET_KEY"),
      secretFinding("EXISTING_VAR"),
    ]);

    expect(result.files).toContain(".env.example");
    const written = await readFile(join(dir, ".env.example"), "utf-8");
    expect(written).toBe("EXISTING_VAR=\nSTRIPE_SECRET_KEY=\n");
  });

  it("preserves existing .gitignore content when appending the .env entries", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-envexample-"));
    await writeFile(join(dir, ".gitignore"), "node_modules\n", "utf-8");

    await applyEnvExampleFix({ repoRoot: dir, dryRun: false }, [secretFinding("API_KEY")]);

    const written = await readFile(join(dir, ".gitignore"), "utf-8");
    expect(written).toBe("node_modules\n.env\n.env*.local\n");
  });

  it("skips the .gitignore write when an .env entry is already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-envexample-"));
    await writeFile(join(dir, ".gitignore"), "node_modules\n.env\n", "utf-8");

    const result = await applyEnvExampleFix({ repoRoot: dir, dryRun: false }, [secretFinding("API_KEY")]);

    expect(result.files).toEqual([".env.example"]);
    const written = await readFile(join(dir, ".gitignore"), "utf-8");
    expect(written).toBe("node_modules\n.env\n");
  });

  it("skips entirely when no env var name can be derived and nothing else to add", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-envexample-"));
    await writeFile(join(dir, ".gitignore"), ".env\n", "utf-8");

    const result = await applyEnvExampleFix({ repoRoot: dir, dryRun: false }, [
      { ...secretFinding("X"), remediation: { summary: "no pattern match here", fixAvailable: true } },
    ]);

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
  });

  it("does not write to disk in dry-run mode", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-envexample-"));

    const result = await applyEnvExampleFix({ repoRoot: dir, dryRun: true }, [secretFinding("API_KEY")]);

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.files).toEqual([".env.example", ".gitignore"]);
    expect(await exists(join(dir, ".env.example"))).toBe(false);
    expect(await exists(join(dir, ".gitignore"))).toBe(false);
  });
});
