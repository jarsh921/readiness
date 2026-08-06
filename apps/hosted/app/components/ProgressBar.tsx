/**
 * Determinate (percent) or indeterminate (animated, no known duration) bar.
 * Use determinate wherever real progress is known (e.g. N of M files read);
 * indeterminate is honest about operations with no incremental signal at
 * all (e.g. a single opaque server request) rather than faking a percentage.
 */
export function ProgressBar({ percent, indeterminate, className }: { percent?: number; indeterminate?: boolean; className?: string }) {
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-surface-raised ${className ?? ""}`}>
      {indeterminate ? (
        <div className="h-full w-1/3 rounded-full bg-tier-green animate-progress-indeterminate" />
      ) : (
        <div
          className="h-full rounded-full bg-tier-green transition-[width] duration-200 ease-out"
          style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }}
        />
      )}
    </div>
  );
}
