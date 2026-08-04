import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";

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

export async function applySentryScaffoldFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "observability.no-error-monitoring";

  // This scaffold is Next.js/npm-specific. The check itself now only marks
  // fixAvailable:true when npm is detected, but guard here too in case
  // this is ever called directly against a Python/Java repo.
  const hasPackageJson = await exists(join(opts.repoRoot, "package.json"));
  if (!hasPackageJson) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no package.json found — this fix only supports Node.js/npm projects" };
  }

  const hasClientConfig = await exists(join(opts.repoRoot, "sentry.client.config.ts"));
  const hasServerConfig = await exists(join(opts.repoRoot, "sentry.server.config.ts"));
  const packageJsonPath = join(opts.repoRoot, "package.json");
  const packageJsonRaw = await readFile(packageJsonPath, "utf-8").catch(() => undefined);

  const computedFiles = computeSentryScaffoldFiles({ hasClientConfig, hasServerConfig, packageJsonRaw });
  if (computedFiles.length === 0) {
    return { checkId, files: [], applied: false, skipped: true, reason: "Sentry config/dependency already present" };
  }

  if (!opts.dryRun) {
    for (const file of computedFiles) {
      await writeFile(join(opts.repoRoot, file.path), file.content, "utf-8");
    }
  }

  return { checkId, files: computedFiles.map((f) => f.path), applied: !opts.dryRun, skipped: false };
}

export interface SentryScaffoldFile {
  path: string;
  content: string;
}

/** Pure — no I/O. Decides which of the two config files (and package.json) still need writing. */
export function computeSentryScaffoldFiles(opts: { hasClientConfig: boolean; hasServerConfig: boolean; packageJsonRaw?: string }): SentryScaffoldFile[] {
  const files: SentryScaffoldFile[] = [];

  if (!opts.hasClientConfig) files.push({ path: "sentry.client.config.ts", content: CLIENT_CONFIG });
  if (!opts.hasServerConfig) files.push({ path: "sentry.server.config.ts", content: SERVER_CONFIG });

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

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
