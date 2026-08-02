import { readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";

const SENTRY_VERSION = "^8.0.0";

const CLIENT_CONFIG = `import * as Sentry from "@sentry/nextjs";

// Placeholder DSN — this is a safe no-op until NEXT_PUBLIC_SENTRY_DSN is set.
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN ?? "",
  tracesSampleRate: 1.0,
});
`;

const SERVER_CONFIG = `import * as Sentry from "@sentry/nextjs";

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

  const files: string[] = [];

  const targets: Array<[string, string]> = [
    ["sentry.client.config.ts", CLIENT_CONFIG],
    ["sentry.server.config.ts", SERVER_CONFIG],
  ];

  for (const [name, content] of targets) {
    const fullPath = join(opts.repoRoot, name);
    if (await exists(fullPath)) continue;
    files.push(name);
    if (!opts.dryRun) await writeFile(fullPath, content, "utf-8");
  }

  const packageJsonPath = join(opts.repoRoot, "package.json");
  const raw = await readFile(packageJsonPath, "utf-8").catch(() => undefined);
  if (raw) {
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const deps = (pkg.dependencies as Record<string, string> | undefined) ?? {};
    if (!deps["@sentry/nextjs"]) {
      deps["@sentry/nextjs"] = SENTRY_VERSION;
      pkg.dependencies = deps;
      files.push("package.json");
      if (!opts.dryRun) {
        await writeFile(packageJsonPath, JSON.stringify(pkg, null, 2) + "\n", "utf-8");
      }
    }
  }

  if (files.length === 0) {
    return { checkId, files: [], applied: false, skipped: true, reason: "Sentry config/dependency already present" };
  }

  return { checkId, files, applied: !opts.dryRun, skipped: false };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
