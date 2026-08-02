import type { SkippedCheck } from "@readiness/core";

export function SkippedChecks({ skipped }: { skipped: SkippedCheck[] }) {
  if (skipped.length === 0) return null;

  return (
    <details className="rounded-lg border border-border bg-surface px-4 py-3 text-sm text-ink-faint">
      <summary className="cursor-pointer list-none">{skipped.length} check(s) skipped for this scan</summary>
      <ul className="mt-2 flex flex-col gap-1 pl-4">
        {skipped.map((s) => (
          <li key={s.checkId}>
            {s.title} — {s.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}
