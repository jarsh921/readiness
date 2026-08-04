import { readFile, writeFile } from "node:fs/promises";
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

  const envExamplePath = join(opts.repoRoot, ".env.example");
  const gitignorePath = join(opts.repoRoot, ".gitignore");
  const existingEnvExample = await safeRead(envExamplePath);
  const existingGitignore = await safeRead(gitignorePath);

  const computed = computeEnvExampleInsertion(existingEnvExample, existingGitignore, secretFindings);
  if (computed.files.length === 0) {
    const reason = secretFindings.every((f) => !extractEnvVarName(f))
      ? "no env var names could be derived from findings"
      : "env vars already scaffolded, nothing to add";
    return { checkId, files: [], applied: false, skipped: true, reason };
  }

  if (!opts.dryRun) {
    if (computed.envExampleContent !== undefined) {
      await writeFile(envExamplePath, computed.envExampleContent, "utf-8");
    }
    if (computed.gitignoreContent !== undefined) {
      await writeFile(gitignorePath, computed.gitignoreContent, "utf-8");
    }
  }

  return { checkId, files: computed.files, applied: !opts.dryRun, skipped: false };
}

export interface EnvExampleComputation {
  /** New full .env.example content, or undefined if no change is needed. */
  envExampleContent?: string;
  /** New full .gitignore content, or undefined if no change is needed. */
  gitignoreContent?: string;
  files: string[];
}

/** Pure — no I/O. `existingEnvExample`/`existingGitignore` are the current file contents (undefined if the file doesn't exist). */
export function computeEnvExampleInsertion(
  existingEnvExample: string | undefined,
  existingGitignore: string | undefined,
  secretFindings: Finding[],
): EnvExampleComputation {
  const envVarNames = [...new Set(secretFindings.map(extractEnvVarName).filter((n): n is string => Boolean(n)))];
  const files: string[] = [];
  let envExampleContent: string | undefined;
  let gitignoreContent: string | undefined;

  if (envVarNames.length > 0) {
    const existing = existingEnvExample ?? "";
    const existingNames = new Set(existing.split("\n").map((line) => line.split("=")[0].trim()).filter(Boolean));
    const newLines = envVarNames.filter((name) => !existingNames.has(name)).map((name) => `${name}=`);

    if (newLines.length > 0) {
      files.push(".env.example");
      const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
      envExampleContent = existing + separator + newLines.join("\n") + "\n";
    }
  }

  const gitignore = existingGitignore ?? "";
  const needsEnvIgnore = !/^\.env\*?\.local$|^\.env$/m.test(gitignore);
  if (needsEnvIgnore) {
    files.push(".gitignore");
    const separator = gitignore.length > 0 && !gitignore.endsWith("\n") ? "\n" : "";
    gitignoreContent = `${gitignore}${separator}.env\n.env*.local\n`;
  }

  return { envExampleContent, gitignoreContent, files };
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
