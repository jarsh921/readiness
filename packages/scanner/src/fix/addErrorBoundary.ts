import { writeFile, mkdir, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";

export const ERROR_BOUNDARY_TEMPLATE = `'use client';

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div style={{ padding: "2rem", textAlign: "center" }}>
      <h2>Something went wrong.</h2>
      <p>{error.message}</p>
      <button onClick={() => reset()}>Try again</button>
    </div>
  );
}
`;

export async function applyErrorBoundaryFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "reliability.missing-error-boundary";

  const target = (await exists(join(opts.repoRoot, "src", "app")))
    ? "src/app/error.tsx"
    : "app/error.tsx";
  const fullPath = join(opts.repoRoot, target);

  if (await exists(fullPath)) {
    return { checkId, files: [target], applied: false, skipped: true, reason: `${target} already exists` };
  }

  if (!opts.dryRun) {
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, ERROR_BOUNDARY_TEMPLATE, "utf-8");
  }

  return {
    checkId,
    files: [target],
    applied: !opts.dryRun,
    skipped: false,
    diffs: [{ file: target, diff: `--- /dev/null\n+++ ${target}\n${ERROR_BOUNDARY_TEMPLATE}` }],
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
