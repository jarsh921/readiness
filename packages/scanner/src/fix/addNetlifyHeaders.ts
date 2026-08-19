import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { unifiedDiff } from "./diffUtil.js";
import { SECURITY_HEADER_ENTRIES } from "./securityHeaderEntries.js";

/**
 * Netlify's own convention: a plain-text _headers file, one path pattern
 * per block, indented header lines beneath it. "/*" matches every route.
 * Also honored by Cloudflare Pages (same file format, same convention),
 * so this fix works there too even though nothing here checks for
 * Cloudflare specifically.
 */
export const NETLIFY_HEADERS_BLOCK = `/*\n${SECURITY_HEADER_ENTRIES.map((h) => `  ${h.key}: ${h.value}`).join("\n")}\n`;

const checkId = "security.missing-headers";

/**
 * Gated on netlify.toml already existing at the repo root — the same
 * "only touch what's already configured" rule as the Next.js fix's
 * next.config.js requirement. Never creates a netlify.toml from scratch:
 * unlike Next.js (a next.config.js/.mjs file is unambiguous proof of the
 * framework itself), a repo with no netlify.toml gives no reliable signal
 * it's ever going to be deployed to Netlify at all.
 */
export async function applyNetlifyHeadersFix(opts: ApplyFixesOptions): Promise<FixResult> {
  if (!(await exists(join(opts.repoRoot, "netlify.toml")))) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no netlify.toml found" };
  }

  // A public/ directory (Vite, Create React App, and most other bundlers'
  // convention for "copy this into the build output untouched") is where
  // _headers needs to live to survive the build — dist/build output itself
  // is a generated artifact, not something to edit or commit to.
  const targetDir = (await exists(join(opts.repoRoot, "public"))) ? "public" : ".";
  const target = targetDir === "." ? "_headers" : `${targetDir}/_headers`;
  const fullPath = join(opts.repoRoot, target);

  const existingContent = await readFile(fullPath, "utf-8").catch(() => undefined);
  const computed = computeNetlifyHeadersInsertion(existingContent);
  if (!computed.applicable) {
    return { checkId, files: [target], applied: false, skipped: true, reason: computed.reason };
  }

  const diff = unifiedDiff(target, existingContent ?? "", computed.newContent);

  if (!opts.dryRun) {
    await mkdir(join(opts.repoRoot, targetDir), { recursive: true });
    await writeFile(fullPath, computed.newContent, "utf-8");
  }

  return { checkId, files: [target], applied: !opts.dryRun, skipped: false, diffs: [{ file: target, diff }] };
}

interface ComputeResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

/**
 * Declines whenever _headers already has real content — Netlify allows
 * multiple path blocks in one file, so blindly appending another "/*"
 * block risks a duplicate/conflicting catch-all rule rather than a clean
 * merge. Only ever writes into a missing or genuinely empty file.
 */
export function computeNetlifyHeadersInsertion(existingContent: string | undefined): ComputeResult {
  if (existingContent !== undefined && existingContent.trim().length > 0) {
    return {
      applicable: false,
      reason: "a _headers file already exists with content — edit it manually instead of risking a conflicting path block",
      newContent: existingContent,
    };
  }
  return { applicable: true, newContent: NETLIFY_HEADERS_BLOCK };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
