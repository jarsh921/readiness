import { readFile, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Finding } from "@readiness/core";
import type { ApplyFixesOptions, FixResult } from "./index.js";

const ENV_VAR_PATTERN = /environment variable \(e\.g\. (\w+)\)/;

/**
 * Narrow, safe fix: scaffolds conventional env var names into .env.example
 * and ensures .env is gitignored. Does NOT rewrite source to replace the
 * hardcoded literal with process.env.X — that requires knowing the app's
 * code well enough not to break it, and stays a yellow guided fix.
 */
export async function applyEnvExampleFix(opts: ApplyFixesOptions, secretFindings: Finding[]): Promise<FixResult> {
  const checkId = "security.exposed-secrets";

  const envVarNames = [...new Set(secretFindings.map(extractEnvVarName).filter((n): n is string => Boolean(n)))];
  if (envVarNames.length === 0) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no env var names could be derived from findings" };
  }

  const envExamplePath = join(opts.repoRoot, ".env.example");
  const existing = (await safeRead(envExamplePath)) ?? "";
  const existingNames = new Set(existing.split("\n").map((line) => line.split("=")[0].trim()).filter(Boolean));

  const newLines = envVarNames.filter((name) => !existingNames.has(name)).map((name) => `${name}=`);
  const files: string[] = [];

  if (newLines.length > 0) {
    files.push(".env.example");
    const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    if (!opts.dryRun) {
      await writeFile(envExamplePath, existing + separator + newLines.join("\n") + "\n", "utf-8");
    }
  }

  const gitignorePath = join(opts.repoRoot, ".gitignore");
  const gitignore = (await safeRead(gitignorePath)) ?? "";
  const needsEnvIgnore = !/^\.env\*?\.local$|^\.env$/m.test(gitignore);
  if (needsEnvIgnore) {
    files.push(".gitignore");
    if (!opts.dryRun) {
      const separator = gitignore.length > 0 && !gitignore.endsWith("\n") ? "\n" : "";
      await appendFile(gitignorePath, `${separator}.env\n.env*.local\n`, "utf-8");
    }
  }

  if (files.length === 0) {
    return { checkId, files: [], applied: false, skipped: true, reason: "env vars already scaffolded, nothing to add" };
  }

  return { checkId, files, applied: !opts.dryRun, skipped: false };
}

function extractEnvVarName(finding: Finding): string | undefined {
  const match = finding.remediation.summary.match(ENV_VAR_PATTERN);
  return match?.[1];
}

async function safeRead(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf-8");
  } catch {
    return undefined;
  }
}
