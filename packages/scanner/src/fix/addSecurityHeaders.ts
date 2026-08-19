import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { unifiedDiff } from "./diffUtil.js";
import { resolveConfigObjectLiteral } from "./braceMatch.js";
import { applyNetlifyHeadersFix } from "./addNetlifyHeaders.js";
import { applyVercelHeadersFix } from "./addVercelHeaders.js";
import { SECURITY_HEADER_ENTRIES } from "./securityHeaderEntries.js";

export { SECURITY_HEADER_ENTRIES } from "./securityHeaderEntries.js";

const NEXT_CONFIG_CANDIDATES = ["next.config.js", "next.config.mjs", "next.config.ts"];

// CJS `module.exports = {...}` and ESM `export default {...}` both need to
// be recognized — a real repo could use either depending on package.json
// "type". Order matters: check the more specific `export default` pattern
// isn't accidentally matched by a broader CJS regex.
const ASSIGNMENT_PATTERNS = [/module\.exports\s*=/, /export\s+default\s+/];

const HEADERS_PROPERTY = `  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
${SECURITY_HEADER_ENTRIES.map((h) => `          { key: "${h.key}", value: "${h.value}" },`).join("\n")}
        ],
      },
    ];
  },
`;

/**
 * Tries each known way to set response headers, in order, and stops at the
 * first one that's actually applicable to this repo — never guesses which
 * platform a repo is deployed to beyond what's already checked into it
 * (an existing next.config.js, netlify.toml, or vercel.json), same "only
 * touch what's already there" rule every target here follows individually.
 * A target with files.length === 0 in its skip result means "wrong
 * platform, not even attempted" (try the next one); a non-empty files
 * array means the right platform was found but couldn't be safely
 * auto-applied (e.g. a _headers file that already has content) — that's
 * the final word, not a signal to keep guessing at other platforms.
 */
export async function applySecurityHeadersFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const nextResult = await applyNextHeadersFix(opts);
  if (nextResult.files.length > 0 || !nextResult.skipped) return nextResult;

  const netlifyResult = await applyNetlifyHeadersFix(opts);
  if (netlifyResult.files.length > 0 || !netlifyResult.skipped) return netlifyResult;

  const vercelResult = await applyVercelHeadersFix(opts);
  if (vercelResult.files.length > 0 || !vercelResult.skipped) return vercelResult;

  return {
    checkId: "security.missing-headers",
    files: [],
    applied: false,
    skipped: true,
    reason: "no next.config.js/.mjs, netlify.toml, or vercel.json found — set these headers manually at wherever this app is served from",
  };
}

async function applyNextHeadersFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "security.missing-headers";

  const configFile = await findExistingFile(opts.repoRoot, NEXT_CONFIG_CANDIDATES);
  if (!configFile) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no next.config.js/.mjs found" };
  }

  const fullPath = join(opts.repoRoot, configFile);
  const originalContent = await readFile(fullPath, "utf-8");

  const computed = computeHeadersInsertion(originalContent);
  if (!computed.applicable) {
    return { checkId, files: [configFile], applied: false, skipped: true, reason: computed.reason };
  }

  const diff = unifiedDiff(configFile, originalContent, computed.newContent);

  if (!opts.dryRun) {
    await writeFile(fullPath, computed.newContent, "utf-8");
  }

  return { checkId, files: [configFile], applied: !opts.dryRun, skipped: false, diffs: [{ file: configFile, diff }] };
}

interface ComputeResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

export function computeHeadersInsertion(content: string): ComputeResult {
  let assignmentEnd: number | undefined;
  for (const pattern of ASSIGNMENT_PATTERNS) {
    const match = pattern.exec(content);
    if (match) {
      assignmentEnd = match.index + match[0].length;
      break;
    }
  }
  if (assignmentEnd === undefined) {
    return { applicable: false, reason: "no module.exports/export default assignment found", newContent: content };
  }

  const span = resolveConfigObjectLiteral(content, assignmentEnd);
  if (!span) {
    return {
      applicable: false,
      reason: "config export isn't a plain object literal, and isn't a recognizable one-level wrapper (e.g. withSentryConfig(nextConfig, ...)) either — edit manually",
      newContent: content,
    };
  }

  const objectBody = content.slice(span.openIndex + 1, span.closeIndex);
  if (/\bheaders\s*[:(]/.test(objectBody)) {
    return {
      applicable: false,
      reason: "a headers key/function already exists in the config — edit it manually instead of risking an unsafe merge",
      newContent: content,
    };
  }

  // Insert right after the opening brace regardless of whether the object
  // was empty — HEADERS_PROPERTY already ends with a trailing comma, so
  // this is valid whether or not other properties follow.
  const newContent = content.slice(0, span.openIndex + 1) + `\n${HEADERS_PROPERTY}` + content.slice(span.openIndex + 1);

  return { applicable: true, newContent };
}

async function findExistingFile(repoRoot: string, candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    try {
      await readFile(join(repoRoot, candidate), "utf-8");
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}
