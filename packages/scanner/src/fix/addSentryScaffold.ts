import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { unifiedDiff } from "./diffUtil.js";
import { findObjectLiteralAfter } from "./braceMatch.js";

export const SENTRY_VERSION = "^8.0.0";

export const CLIENT_CONFIG = `import * as Sentry from "@sentry/nextjs";

// Placeholder DSN — this is a safe no-op until NEXT_PUBLIC_SENTRY_DSN is set.
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN ?? "",
  tracesSampleRate: 1.0,
});
`;

export const SERVER_CONFIG = `import * as Sentry from "@sentry/nextjs";

// Placeholder DSN — this is a safe no-op until SENTRY_DSN is set.
Sentry.init({
  dsn: process.env.SENTRY_DSN ?? "",
  tracesSampleRate: 1.0,
});
`;

export const EDGE_CONFIG = `import * as Sentry from "@sentry/nextjs";

// Placeholder DSN — this is a safe no-op until SENTRY_DSN is set.
Sentry.init({
  dsn: process.env.SENTRY_DSN ?? "",
  tracesSampleRate: 1.0,
});
`;

// Next.js's own hook (stable since 13.4, no config flag needed) — without
// this, sentry.server.config.ts/sentry.edge.config.ts are never imported by
// anything and just sit there doing nothing. Split by NEXT_RUNTIME because
// the server config can use Node-only APIs the edge runtime doesn't have.
export const INSTRUMENTATION_CONFIG = `export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}
`;

const NEXT_CONFIG_CANDIDATES = ["next.config.js", "next.config.mjs", "next.config.ts"];

// CJS `module.exports = {...}` and ESM `export default {...}` both need to
// be recognized — a real repo could use either depending on package.json
// "type". Order matters: check the more specific `export default` pattern
// isn't accidentally matched by a broader CJS regex.
const ASSIGNMENT_PATTERNS: { pattern: RegExp; isEsm: boolean }[] = [
  { pattern: /export\s+default\s+/, isEsm: true },
  { pattern: /module\.exports\s*=/, isEsm: false },
];

export async function applySentryScaffoldFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "observability.no-error-monitoring";

  const hasPackageJson = await exists(join(opts.repoRoot, "package.json"));
  if (!hasPackageJson) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no package.json found — this fix only supports Node.js/npm projects" };
  }

  const hasClientConfig = await exists(join(opts.repoRoot, "sentry.client.config.ts"));
  const hasServerConfig = await exists(join(opts.repoRoot, "sentry.server.config.ts"));
  const hasEdgeConfig = await exists(join(opts.repoRoot, "sentry.edge.config.ts"));
  const hasInstrumentation = (await exists(join(opts.repoRoot, "instrumentation.ts"))) || (await exists(join(opts.repoRoot, "instrumentation.js")));
  const packageJsonRaw = await readFile(join(opts.repoRoot, "package.json"), "utf-8").catch(() => undefined);

  const computedFiles = computeSentryScaffoldFiles({ hasClientConfig, hasServerConfig, hasEdgeConfig, hasInstrumentation, packageJsonRaw });
  const configWrap = await computeNextConfigWrap(opts.repoRoot);

  if (computedFiles.length === 0 && !configWrap.applicable) {
    return { checkId, files: [], applied: false, skipped: true, reason: "Sentry config/dependency already present" };
  }

  if (!opts.dryRun) {
    for (const file of computedFiles) {
      await writeFile(join(opts.repoRoot, file.path), file.content, "utf-8");
    }
    if (configWrap.applicable) {
      await writeFile(join(opts.repoRoot, configWrap.configFile), configWrap.newContent, "utf-8");
    }
  }

  const files = computedFiles.map((f) => f.path);
  const diffs: Array<{ file: string; diff: string }> = [];
  if (configWrap.applicable) {
    files.push(configWrap.configFile);
    diffs.push({ file: configWrap.configFile, diff: configWrap.diff });
  }

  // withSentryConfig() is what actually gets sentry.client.config.ts loaded
  // into the client bundle — without it, error capture still works
  // server-side (instrumentation.ts doesn't depend on next.config at all),
  // but client-side capture silently never starts. Surface that clearly
  // rather than silently shipping a half-working fix.
  const reason = !configWrap.applicable
    ? `wrote ${files.length} file(s), but couldn't automatically wrap next.config: ${configWrap.reason}. Client-side error capture won't work until next.config's export is wrapped in withSentryConfig() — add it manually.`
    : undefined;

  return { checkId, files, applied: !opts.dryRun, skipped: false, reason, diffs: diffs.length > 0 ? diffs : undefined };
}

export interface SentryScaffoldFile {
  path: string;
  content: string;
}

/** Pure — no I/O. Decides which scaffold files (and package.json) still need writing. */
export function computeSentryScaffoldFiles(opts: {
  hasClientConfig: boolean;
  hasServerConfig: boolean;
  hasEdgeConfig: boolean;
  hasInstrumentation: boolean;
  packageJsonRaw?: string;
}): SentryScaffoldFile[] {
  const files: SentryScaffoldFile[] = [];

  if (!opts.hasClientConfig) files.push({ path: "sentry.client.config.ts", content: CLIENT_CONFIG });
  if (!opts.hasServerConfig) files.push({ path: "sentry.server.config.ts", content: SERVER_CONFIG });
  if (!opts.hasEdgeConfig) files.push({ path: "sentry.edge.config.ts", content: EDGE_CONFIG });
  if (!opts.hasInstrumentation) files.push({ path: "instrumentation.ts", content: INSTRUMENTATION_CONFIG });

  if (opts.packageJsonRaw) {
    const pkg = JSON.parse(opts.packageJsonRaw) as Record<string, unknown>;
    const deps = (pkg.dependencies as Record<string, string> | undefined) ?? {};
    if (!deps["@sentry/nextjs"]) {
      deps["@sentry/nextjs"] = SENTRY_VERSION;
      pkg.dependencies = deps;
      files.push({ path: "package.json", content: JSON.stringify(pkg, null, 2) + "\n" });
    }
  }

  return files;
}

interface ComputeWrapResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

/**
 * Pure — no I/O. Shared by both write paths: applySentryScaffoldFix reads
 * from real disk, computeFixesForPR.ts (the hosted app's PR flow) reads via
 * a RepoHandle (e.g. an in-memory GitHub tarball) — same contract as
 * computeHeadersInsertion in addSecurityHeaders.ts, kept separate here only
 * because IT already existed as one function and this one is new.
 */
export function computeSentryConfigWrap(content: string): ComputeWrapResult {
  if (/withSentryConfig\s*\(/.test(content)) {
    return { applicable: false, reason: "next.config already calls withSentryConfig — nothing to change", newContent: content };
  }

  let assignment: { end: number; isEsm: boolean } | undefined;
  for (const { pattern, isEsm } of ASSIGNMENT_PATTERNS) {
    const match = pattern.exec(content);
    if (match) {
      assignment = { end: match.index + match[0].length, isEsm };
      break;
    }
  }
  if (!assignment) {
    return { applicable: false, reason: "no module.exports/export default assignment found in next.config — edit manually", newContent: content };
  }

  let i = assignment.end;
  while (i < content.length && /\s/.test(content[i])) i++;

  let wrapOpenIndex: number;
  let wrapCloseIndex: number;
  if (content[i] === "{") {
    const span = findObjectLiteralAfter(content, i);
    if (!span) {
      return { applicable: false, reason: "next.config's exported object literal has unbalanced braces — edit manually", newContent: content };
    }
    wrapOpenIndex = span.openIndex;
    wrapCloseIndex = span.closeIndex + 1;
  } else {
    const identMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(content.slice(i));
    if (!identMatch) {
      return { applicable: false, reason: "next.config's export isn't a plain object or identifier — edit manually", newContent: content };
    }
    const afterIdent = i + identMatch[0].length;
    // Don't chase nested wrapper calls (e.g. withBundleAnalyzer(nextConfig))
    // — same "can't safely edit this, skip" contract as braceMatch.ts's own
    // resolveConfigObjectLiteral.
    if (content[afterIdent] === "(") {
      return {
        applicable: false,
        reason: "next.config's export is already wrapped in another function call — add withSentryConfig manually",
        newContent: content,
      };
    }
    wrapOpenIndex = i;
    wrapCloseIndex = afterIdent;
  }

  const wrapped = content.slice(wrapOpenIndex, wrapCloseIndex);
  let newContent = content.slice(0, wrapOpenIndex) + `withSentryConfig(${wrapped})` + content.slice(wrapCloseIndex);

  // Simplest always-correct placement: ESM import order doesn't matter, and
  // prepending avoids needing to parse any existing import block. Applied
  // to newContent (post-wrap), not the original — the wrap above already
  // consumed the original's offsets, and prepending would shift them.
  newContent = assignment.isEsm
    ? `import { withSentryConfig } from "@sentry/nextjs";\n${newContent}`
    : `const { withSentryConfig } = require("@sentry/nextjs");\n${newContent}`;

  return { applicable: true, newContent };
}

interface NextConfigWrapResult {
  applicable: boolean;
  reason?: string;
  configFile: string;
  newContent: string;
  diff: string;
}

async function computeNextConfigWrap(repoRoot: string): Promise<NextConfigWrapResult> {
  const configFile = await findExistingConfigFile(repoRoot);
  if (!configFile) return { applicable: false, reason: "no next.config.js/.mjs/.ts found", configFile: "", newContent: "", diff: "" };

  const originalContent = await readFile(join(repoRoot, configFile), "utf-8");
  const computed = computeSentryConfigWrap(originalContent);
  if (!computed.applicable) {
    return { applicable: false, reason: computed.reason, configFile: "", newContent: "", diff: "" };
  }

  const diff = unifiedDiff(configFile, originalContent, computed.newContent);
  return { applicable: true, configFile, newContent: computed.newContent, diff };
}

async function findExistingConfigFile(repoRoot: string): Promise<string | undefined> {
  for (const candidate of NEXT_CONFIG_CANDIDATES) {
    try {
      await readFile(join(repoRoot, candidate), "utf-8");
      return candidate;
    } catch {
      continue;
    }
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
