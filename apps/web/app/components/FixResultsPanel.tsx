import type { FixResult } from "@readiness/scanner";

export function FixResultsPanel({ fixResults, dryRun }: { fixResults: FixResult[]; dryRun: boolean }) {
  if (fixResults.length === 0) {
    return <p className="text-sm text-ink-faint">No auto-fixable findings for this scan.</p>;
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-4 py-3 text-sm">
      <p className="font-medium text-ink">{dryRun ? "Fix preview — nothing written to disk" : "Applied fixes"}</p>
      {fixResults.map((r) => (
        <div key={r.checkId} className="border-t border-border pt-2 first:border-t-0 first:pt-0">
          {r.skipped ? (
            <p className="text-ink-faint">
              {r.checkId}: skipped — {r.reason}
            </p>
          ) : (
            <>
              <p className="text-tier-green">
                {r.checkId}: {dryRun ? "would write" : "wrote"} {r.files.join(", ")}
              </p>
              {dryRun &&
                r.diffs?.map(({ file, diff }) => (
                  <pre key={file} className="mt-1 overflow-x-auto rounded bg-bg p-2 font-mono text-xs text-ink-dim">
                    {diff}
                  </pre>
                ))}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
