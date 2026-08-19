"use client";

import { useMemo, useState } from "react";
import type { Domain, ScoredFinding } from "@readiness/core";
import { severityTier, effectiveSeverity } from "../lib/severity";

const TIER_LABEL: Record<ScoredFinding["remediationTier"], string> = {
  green: "auto-fix",
  yellow: "guided",
  red: "decision",
};

// Badge colors are deliberately distinct from the row's severity coloring
// below — auto-fix/guided/decision is about remediation effort, not risk,
// and reusing red/yellow/green for both reads as a severity signal it isn't.
const TIER_BADGE_CLASS: Record<ScoredFinding["remediationTier"], string> = {
  green: "border-badge-autofix text-badge-autofix bg-badge-autofix-dim",
  yellow: "border-badge-guided text-badge-guided bg-badge-guided-dim",
  red: "border-badge-decision text-badge-decision bg-badge-decision-dim",
};

// The row's left-edge accent is severity, not remediation tier: red needs
// addressing ASAP, yellow is in between, green is lower priority.
const SEVERITY_BORDER_CLASS: Record<ReturnType<typeof severityTier>, string> = {
  red: "border-tier-red",
  yellow: "border-tier-yellow",
  green: "border-tier-green",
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

const DOMAIN_LABEL: Record<Domain, string> = {
  security: "Security",
  reliability: "Reliability",
  observability: "Observability",
  functional: "Functional",
  accessibility: "Accessibility",
};

// Fixed priority order for section headings — security leads because it's
// consistently the highest-stakes domain, not because of alphabetical order
// or the order findings happen to arrive in.
const DOMAIN_ORDER: Domain[] = ["security", "reliability", "observability", "functional", "accessibility"];

type SortKey = "severity" | "confidence" | "riskReductionPerEffort";
type SortDir = "asc" | "desc";

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "severity", label: "Severity" },
  { key: "confidence", label: "Confidence" },
  { key: "riskReductionPerEffort", label: "Risk/Effort" },
];

export function PunchList({
  findings,
  isExample,
  dismissedIds,
  onToggleDismiss,
}: {
  findings: ScoredFinding[];
  isExample?: boolean;
  /** Finding IDs the user has reviewed and dismissed — omitted (not just empty) on the example section, where dismissal doesn't apply at all. */
  dismissedIds?: Set<string>;
  onToggleDismiss?: (findingId: string) => void;
}) {
  const [sortKey, setSortKey] = useState<SortKey>("severity");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  // Grouped into one section per domain (fixed DOMAIN_ORDER, empty domains
  // omitted) instead of one flat list — feedback was that mixing security
  // findings in with everything else buried them. The sort control still
  // applies, just scoped within each section rather than across all of them.
  const sections = useMemo(() => {
    const sortValue = (f: ScoredFinding) => (sortKey === "severity" ? effectiveSeverity(f) : f[sortKey]);
    const sortItems = (items: ScoredFinding[]) =>
      [...items].sort((a, b) => {
        const diff = sortValue(a) - sortValue(b);
        return sortDir === "desc" ? -diff : diff;
      });

    return DOMAIN_ORDER.map((domain) => ({ domain, items: sortItems(findings.filter((f) => f.domain === domain)) })).filter(
      (section) => section.items.length > 0,
    );
  }, [findings, sortKey, sortDir]);

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  }

  if (findings.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-surface px-6 py-8 text-center text-ink-dim">
        No findings — nothing in scope for this scan flagged an issue.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-end gap-1 px-4">
        <span className="text-xs text-ink-faint">Sort by</span>
        {SORT_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            onClick={() => handleSort(opt.key)}
            className={`cursor-pointer rounded px-2 py-1 font-mono text-xs transition-colors ${
              sortKey === opt.key ? "bg-surface-raised text-ink" : "text-ink-faint hover:text-ink-dim"
            }`}
          >
            {opt.label}
            {sortKey === opt.key && <span className="ml-1">{sortDir === "desc" ? "↓" : "↑"}</span>}
          </button>
        ))}
      </div>

      {sections.map(({ domain, items }) => (
        <section key={domain} className="flex flex-col gap-2">
          <h2 className="px-4 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            {DOMAIN_LABEL[domain]} <span className="font-normal normal-case text-ink-faint">({items.length})</span>
          </h2>
          <ol className="flex flex-col gap-2">
            {items.map((f) => (
              <FindingRow
                key={f.id}
                finding={f}
                isExample={isExample}
                dismissed={dismissedIds?.has(f.id) ?? false}
                onToggleDismiss={onToggleDismiss}
              />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function FindingRow({
  finding: f,
  isExample,
  dismissed,
  onToggleDismiss,
}: {
  finding: ScoredFinding;
  isExample?: boolean;
  dismissed: boolean;
  onToggleDismiss?: (findingId: string) => void;
}) {
  return (
    <li className={`rounded-lg border-l-4 border-y border-r border-border bg-surface ${SEVERITY_BORDER_CLASS[severityTier(effectiveSeverity(f))]} ${dismissed ? "opacity-50" : ""}`}>
      <details className="group">
        <summary
          // Stacked on mobile so nothing gets crushed into an
          // unreadable single line — found live, the title and the
          // sev/conf/risk-effort line (previously hidden below the sm:
          // breakpoint entirely) were both effectively unreadable on a
          // real phone screen. Reverts to the original single-row
          // layout at sm: and up.
          className="flex cursor-pointer list-none flex-col gap-1.5 px-4 py-3 [&::-webkit-details-marker]:hidden sm:flex-row sm:items-center sm:gap-3"
          // Same rationale as ScoreBadge's isExample prefix: this row is
          // visually identical to a real finding by design, so its
          // accessible name (otherwise just its own text content) needs
          // an explicit marker or it's indistinguishable from a real
          // scan's own findings to a screen reader or an agent. Domain is
          // still named here even though the chip is gone from the visible
          // row — a screen reader user tabbing row-by-row (not necessarily
          // via heading navigation) still gets that context.
          aria-label={isExample ? `Example — ${TIER_LABEL[f.remediationTier]} ${DOMAIN_LABEL[f.domain]} ${f.title}` : undefined}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded border px-1.5 py-0.5 font-mono text-xs ${TIER_BADGE_CLASS[f.remediationTier]}`}>{TIER_LABEL[f.remediationTier]}</span>
            {dismissed && <span className="shrink-0 rounded border border-border bg-surface-raised px-1.5 py-0.5 text-xs text-ink-faint">Dismissed</span>}
            {/* Visible without expanding the row — someone scanning the
                list for false positives needs to see which page a finding
                came from before deciding whether it's worth opening.
                stopPropagation keeps the click from also toggling the
                parent <details> open/closed. */}
            {f.locator?.url && (
              <a
                href={f.locator.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                title={f.locator.url}
                className="max-w-[10rem] truncate rounded border border-border px-1.5 py-0.5 font-mono text-xs text-ink-faint underline-offset-2 hover:text-ink-dim hover:underline sm:max-w-[16rem]"
              >
                {locatorPath(f.locator.url)}
                {f.locator.urls && f.locator.urls.length > 1 ? ` +${f.locator.urls.length - 1} more` : ""}
              </a>
            )}
          </div>
          {/* title= gives desktop mouse users a free native hover preview
              when sm:truncate cuts this off — but the expanded panel
              below (opened by clicking this row, which every finding
              already supports) is the reliable way to read the full
              text on touch/mobile, where hover doesn't exist at all. */}
          <span className={`text-sm text-ink sm:flex-1 sm:truncate ${dismissed ? "line-through" : ""}`} title={f.title}>
            {f.title}
          </span>
          <span className="shrink-0 font-mono text-xs text-ink-faint">
            sev {f.severity} · conf {f.confidence.toFixed(2)} · risk/effort {f.riskReductionPerEffort.toFixed(2)}
          </span>
          <svg className="h-4 w-4 shrink-0 self-end text-ink-faint transition-transform group-open:rotate-90 sm:self-auto" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
          </svg>
        </summary>
        <div className="border-t border-border px-4 py-3 text-sm">
          {/* Restated in full here — the summary row above truncates on
              desktop (sm:truncate) with no reliable way to read the rest
              on touch, where hover previews don't exist. */}
          <p className="font-medium text-ink">{f.title}</p>
          <p className="mt-1 text-ink-dim">{f.detail}</p>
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
          {onToggleDismiss && !isExample && (
            <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
              {dismissed ? (
                <>
                  <span className="text-xs text-ink-faint">Dismissed — not counted toward your score.</span>
                  <button type="button" onClick={() => onToggleDismiss(f.id)} className="cursor-pointer text-xs text-ink-dim underline-offset-2 hover:underline">
                    Undo
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => onToggleDismiss(f.id)}
                  className="cursor-pointer rounded border border-border px-2 py-1 text-xs text-ink-dim transition-colors hover:border-tier-green hover:text-tier-green"
                >
                  Confirmed — no change needed
                </button>
              )}
            </div>
          )}
        </div>
      </details>
    </li>
  );
}
