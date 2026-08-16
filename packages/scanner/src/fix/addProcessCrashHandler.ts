import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { SERVER_ENTRY_CANDIDATES } from "../util/findServerEntryFile.js";

export const CRASH_HANDLER_TEMPLATE = `
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason);
  process.exit(1);
});
`;

/**
 * A plain append, not an insertion at a specific point — unlike the headers
 * fix (which must land inside an existing config object), top-level
 * process.on() calls are valid anywhere in module scope, so appending after
 * the file's existing content is always syntactically safe for both CJS and
 * ESM entry files.
 */
export function computeCrashHandlerInsertion(existingContent: string): { newContent: string } {
  return { newContent: `${existingContent.trimEnd()}\n${CRASH_HANDLER_TEMPLATE}` };
}

export async function applyProcessCrashHandlerFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "reliability.missing-process-crash-handler";

  const target = await findEntryFileOnDisk(opts.repoRoot);
  if (!target) {
    return {
      checkId,
      files: [],
      applied: false,
      skipped: true,
      reason: 'couldn\'t determine the server\'s entry file (checked package.json\'s "main" and common filenames) — add the handler manually to wherever your server starts',
    };
  }

  const fullPath = join(opts.repoRoot, target);
  const existingContent = await readFile(fullPath, "utf-8");
  const { newContent } = computeCrashHandlerInsertion(existingContent);

  if (!opts.dryRun) {
    await writeFile(fullPath, newContent, "utf-8");
  }

  return {
    checkId,
    files: [target],
    applied: !opts.dryRun,
    skipped: false,
    diffs: [{ file: target, diff: `--- ${target}\n+++ ${target}\n${CRASH_HANDLER_TEMPLATE}` }],
  };
}

async function findEntryFileOnDisk(repoRoot: string): Promise<string | undefined> {
  const packageJsonPath = join(repoRoot, "package.json");
  if (await exists(packageJsonPath)) {
    try {
      const pkg = JSON.parse(await readFile(packageJsonPath, "utf-8")) as { main?: unknown };
      if (typeof pkg.main === "string" && (await exists(join(repoRoot, pkg.main)))) return pkg.main;
    } catch {
      // malformed package.json — fall through to candidate filenames
    }
  }
  for (const candidate of SERVER_ENTRY_CANDIDATES) {
    if (await exists(join(repoRoot, candidate))) return candidate;
  }
  return undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
