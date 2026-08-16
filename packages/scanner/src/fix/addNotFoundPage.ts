import { writeFile, mkdir, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";

export const NOT_FOUND_PAGE_TEMPLATE = `export default function NotFound() {
  return (
    <div style={{ padding: "2rem", textAlign: "center" }}>
      <h2>Page not found</h2>
      <p>The page you're looking for doesn't exist or has moved.</p>
      <a href="/">Back to home</a>
    </div>
  );
}
`;

export async function applyNotFoundPageFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "functional.generic-error-page";

  const target = (await exists(join(opts.repoRoot, "src", "app"))) ? "src/app/not-found.tsx" : "app/not-found.tsx";
  const fullPath = join(opts.repoRoot, target);

  if (await exists(fullPath)) {
    return { checkId, files: [target], applied: false, skipped: true, reason: `${target} already exists` };
  }

  if (!opts.dryRun) {
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, NOT_FOUND_PAGE_TEMPLATE, "utf-8");
  }

  return {
    checkId,
    files: [target],
    applied: !opts.dryRun,
    skipped: false,
    diffs: [{ file: target, diff: `--- /dev/null\n+++ ${target}\n${NOT_FOUND_PAGE_TEMPLATE}` }],
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
