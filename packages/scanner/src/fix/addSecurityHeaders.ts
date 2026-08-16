import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { unifiedDiff } from "./diffUtil.js";
import { resolveConfigObjectLiteral } from "./braceMatch.js";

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
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
`;

export async function applySecurityHeadersFix(opts: ApplyFixesOptions): Promise<FixResult> {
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
