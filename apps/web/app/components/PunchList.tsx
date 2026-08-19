import type { ScoredFinding } from "@readiness/core";

const TIER_LABEL: Record<ScoredFinding["remediationTier"], string> = {
  green: "auto-fix",
  yellow: "guided",
  red: "decision",
};

const TIER_CLASS: Record<ScoredFinding["remediationTier"], string> = {
  green: "border-tier-green text-tier-green bg-tier-green-dim",
  yellow: "border-tier-yellow text-tier-yellow bg-tier-yellow-dim",
  red: "border-tier-red text-tier-red bg-tier-red-dim",
};

// Compact label for the collapsed row — the full URL is too long to sit
// next to the title, but the path alone ("/pricing") is usually enough to
// tell at a glance whether this finding is even about a page you care
// about, without expanding the row. Falls back to the raw string for
// anything that isn't a valid absolute URL.
function locatorPath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

const DOMAIN_LABEL: Record<ScoredFinding["domain"], string> = {
  security: "Security",
  reliability: "Reliability",
  observability: "Observability",
  functional: "Functional",
  accessibility: "Accessibility",
};

export function PunchList({ findings }: { findings: ScoredFinding[] }) {
  if (findings.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-surface px-6 py-8 text-center text-ink-dim">
        No findings — nothing in scope for this scan flagged an issue.
      </div>
    );
  }

  return (
    <ol className="flex flex-col gap-2">
      {findings.map((f, i) => (
        <li key={f.id} className={`rounded-lg border-l-4 border-y border-r border-border bg-surface ${TIER_CLASS[f.remediationTier].split(" ")[0]}`}>
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
              <span className="font-mono text-xs text-ink-faint tabular-nums">{String(i + 1).padStart(2, "0")}</span>
              <span className={`rounded border px-1.5 py-0.5 font-mono text-xs ${TIER_CLASS[f.remediationTier]}`}>{TIER_LABEL[f.remediationTier]}</span>
              <span className="rounded bg-surface-raised px-1.5 py-0.5 text-xs text-ink-dim">{DOMAIN_LABEL[f.domain]}</span>
              <span className="flex-1 truncate text-sm text-ink">{f.title}</span>
              {/* Visible without expanding the row — stopPropagation keeps
                  the click from also toggling the parent <details>. */}
              {f.locator?.url && (
                <a
                  href={f.locator.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  title={f.locator.url}
                  className="hidden max-w-[10rem] shrink-0 truncate rounded border border-border px-1.5 py-0.5 font-mono text-xs text-ink-faint underline-offset-2 hover:text-ink-dim hover:underline sm:inline-block"
                >
                  {locatorPath(f.locator.url)}
                  {f.locator.urls && f.locator.urls.length > 1 ? ` +${f.locator.urls.length - 1} more` : ""}
                </a>
              )}
              <span className="hidden shrink-0 font-mono text-xs text-ink-faint sm:inline">
                sev {f.severity} · conf {f.confidence.toFixed(2)} · risk/effort {f.riskReductionPerEffort.toFixed(2)}
              </span>
              <svg className="h-4 w-4 shrink-0 text-ink-faint transition-transform group-open:rotate-90" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
              </svg>
            </summary>
            <div className="border-t border-border px-4 py-3 text-sm">
              <p className="text-ink-dim">{f.detail}</p>
              {f.locator?.file && (
                <p className="mt-2 font-mono text-xs text-ink-faint">
                  at {f.locator.file}
                  {f.locator.line ? `:${f.locator.line}` : ""}
                </p>
              )}
              {f.locator?.urls && f.locator.urls.length > 1 ? (
                <div className="mt-2">
                  <p className="font-mono text-xs text-ink-faint">Seen on {f.locator.urls.length} pages:</p>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {f.locator.urls.map((url) => (
                      <li key={url}>
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="font-mono text-xs text-ink-faint underline-offset-2 hover:text-ink-dim hover:underline"
                        >
                          {url}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                f.locator?.url && (
                  <p className="mt-2 font-mono text-xs text-ink-faint">
                    at{" "}
                    <a
                      href={f.locator.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="underline-offset-2 hover:text-ink-dim hover:underline"
                    >
                      {f.locator.url}
                    </a>
                  </p>
                )
              )}
              <p className="mt-3">
                <span className="text-ink-dim">fix: </span>
                <span className="text-ink">{f.remediation.summary}</span>
              </p>
              {f.remediation.guidance && <p className="mt-1 text-xs text-ink-faint">{f.remediation.guidance}</p>}
            </div>
          </details>
        </li>
      ))}
    </ol>
  );
}
