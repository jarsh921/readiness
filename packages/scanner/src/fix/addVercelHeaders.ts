import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { unifiedDiff } from "./diffUtil.js";
import { SECURITY_HEADER_ENTRIES } from "./securityHeaderEntries.js";

const checkId = "security.missing-headers";

/**
 * Gated on vercel.json already existing — a Next.js app on Vercel doesn't
 * need this at all (next.config.js's headers() already works there, and
 * the orchestrator in addSecurityHeaders.ts tries that path first), so
 * this only ever matters for a non-Next.js static build (Vite, CRA, plain
 * static export, etc.) that already has Vercel-specific config checked in.
 * Same "only touch what's already configured" rule as every other target
 * here — a repo with no vercel.json gives no reliable signal it's ever
 * going to be deployed to Vercel.
 */
export async function applyVercelHeadersFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const target = "vercel.json";
  const fullPath = join(opts.repoRoot, target);
  if (!(await exists(fullPath))) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no vercel.json found" };
  }

  const originalContent = await readFile(fullPath, "utf-8");
  const computed = computeVercelHeadersInsertion(originalContent);
  if (!computed.applicable) {
    return { checkId, files: [target], applied: false, skipped: true, reason: computed.reason };
  }

  const diff = unifiedDiff(target, originalContent, computed.newContent);

  if (!opts.dryRun) {
    await writeFile(fullPath, computed.newContent, "utf-8");
  }

  return { checkId, files: [target], applied: !opts.dryRun, skipped: false, diffs: [{ file: target, diff }] };
}

interface ComputeResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

interface VercelHeaderRule {
  source?: unknown;
  headers?: unknown;
}

/**
 * Merges a new catch-all headers rule into vercel.json's existing
 * `headers` array (creating it if absent) — every other top-level key
 * (buildCommand, redirects, rewrites, ...) and any existing headers rules
 * pass through untouched. Declines if a rule already targets every route
 * ("/(.*)"), the same source pattern this fix would add, rather than risk
 * a duplicate/conflicting catch-all.
 */
export function computeVercelHeadersInsertion(existingContent: string): ComputeResult {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(existingContent) as Record<string, unknown>;
  } catch {
    return { applicable: false, reason: "vercel.json isn't valid JSON — edit it manually", newContent: existingContent };
  }

  const existingHeaders = Array.isArray(parsed.headers) ? (parsed.headers as VercelHeaderRule[]) : [];
  const hasCatchAll = existingHeaders.some((rule) => rule.source === "/(.*)");
  if (hasCatchAll) {
    return {
      applicable: false,
      reason: "vercel.json already has a headers rule for all routes — edit it manually instead of risking a conflicting rule",
      newContent: existingContent,
    };
  }

  const newRule = {
    source: "/(.*)",
    headers: SECURITY_HEADER_ENTRIES.map((h) => ({ key: h.key, value: h.value })),
  };

  const updated = { ...parsed, headers: [...existingHeaders, newRule] };
  return { applicable: true, newContent: `${JSON.stringify(updated, null, 2)}\n` };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
