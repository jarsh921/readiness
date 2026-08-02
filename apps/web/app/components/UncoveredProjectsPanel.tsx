import type { UncoveredProject } from "@readiness/core";

export function UncoveredProjectsPanel({ uncoveredProjects }: { uncoveredProjects: UncoveredProject[] }) {
  const selfUncovered = uncoveredProjects.find((p) => p.isTarget);
  const siblingsNotThisRun = uncoveredProjects.filter((p) => !p.isTarget && p.supported);
  const siblingsUnsupported = uncoveredProjects.filter((p) => !p.isTarget && !p.supported);

  if (!selfUncovered && siblingsNotThisRun.length === 0 && siblingsUnsupported.length === 0) return null;

  return (
    <div className="flex flex-col gap-3">
      {selfUncovered && (
        <div className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-4 py-3 text-sm text-tier-red">
          This looks like a {selfUncovered.ecosystem} project — no checks exist for that ecosystem yet (supported: Node.js/JS, Python,
          Java/Maven). The score above reflects almost no real coverage, not a clean bill of health.
        </div>
      )}

      {siblingsNotThisRun.length > 0 && (
        <div className="rounded-lg border border-tier-yellow/40 bg-tier-yellow-dim px-4 py-3 text-sm text-tier-yellow">
          <p>{siblingsNotThisRun.length} other project(s) in this repo weren&apos;t scanned by this run — rerun pointed at each:</p>
          <ul className="mt-1 pl-4 font-mono text-xs">
            {siblingsNotThisRun.map((p) => (
              <li key={p.path}>
                {p.path} ({p.ecosystem})
              </li>
            ))}
          </ul>
        </div>
      )}

      {siblingsUnsupported.length > 0 && (
        <div className="rounded-lg border border-border bg-surface px-4 py-3 text-sm text-ink-faint">
          <p>{siblingsUnsupported.length} other project(s) use an unsupported ecosystem (no checks exist yet):</p>
          <ul className="mt-1 pl-4 font-mono text-xs">
            {siblingsUnsupported.map((p) => (
              <li key={p.path}>
                {p.path} ({p.ecosystem})
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
