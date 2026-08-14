"use client";

import { useEffect, useState } from "react";
import { ScoreBadge } from "../ScoreBadge";
import { PunchList } from "../PunchList";
import { EXAMPLE_FINDINGS, EXAMPLE_SCORE } from "../../lib/exampleScan";
import { severityTier, effectiveSeverity } from "../../lib/severity";
import type { ShowcasePr as ShowcasePrData } from "../../lib/showcasePr";

function ExampleFallback() {
  const severityCounts = EXAMPLE_FINDINGS.reduce(
    (acc, f) => {
      acc[severityTier(effectiveSeverity(f))]++;
      return acc;
    },
    { green: 0, yellow: 0, red: 0 },
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="font-mono text-ink-faint">example scan results</p>
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-4">
          <ScoreBadge score={EXAMPLE_SCORE} isExample />
          <p className="font-mono text-sm text-ink-dim">
            {EXAMPLE_FINDINGS.length} findings — <span className="text-tier-red">{severityCounts.red} critical</span>,{" "}
            <span className="text-tier-yellow">{severityCounts.yellow} moderate</span>,{" "}
            <span className="text-tier-green">{severityCounts.green} low</span>
          </p>
        </div>
        <PunchList findings={EXAMPLE_FINDINGS} isExample />
      </div>
    </div>
  );
}

/**
 * Shows a real fix PR (see lib/showcasePr.ts) instead of a static mock —
 * fetched client-side since page.tsx (and everything it renders) is a
 * Client Component tree already, same pattern this page already uses for
 * /api/github/repos etc. Falls back to the exact same static example this
 * replaced whenever the real PR isn't available yet (still loading) or
 * couldn't be fetched/parsed — a landing page that quietly falls back is
 * always better than one with a broken hero section.
 */
export function ShowcasePr() {
  const [pr, setPr] = useState<ShowcasePrData | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/showcase-pr")
      .then((res) => res.json())
      .then((data: ShowcasePrData | null) => {
        if (!cancelled) setPr(data);
      })
      .catch(() => {
        if (!cancelled) setPr(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!pr) return <ExampleFallback />;

  return (
    <div className="flex flex-col gap-3">
      <p className="font-mono text-ink-faint">
        a real PR SlopStopper opened —{" "}
        <a href={pr.prUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-ink-dim">
          {pr.owner}/{pr.repo}#{pr.prNumber} ↗
        </a>
      </p>
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
        <h3 className="text-base font-semibold leading-snug text-ink sm:text-lg">{pr.title}</h3>

        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-medium text-ink-dim">Addresses:</p>
          <ul className="flex flex-col gap-1">
            {pr.addresses.map((label) => (
              <li key={label} className="font-mono text-sm text-ink-dim before:mr-2 before:text-ink-faint before:content-['-']">
                {label}
              </li>
            ))}
          </ul>
        </div>

        {pr.lockfileWarning && <p className="text-sm text-tier-yellow">{pr.lockfileWarning}</p>}

        {pr.aiFixes.length > 0 && (
          <div className="flex flex-col gap-2 rounded-xl border border-badge-guided/40 bg-badge-guided-dim p-4">
            <p className="text-sm font-semibold text-badge-guided">
              AI-generated fixes ({pr.aiFixes.length}) — written by an LLM, review carefully
            </p>
            <ul className="flex flex-col gap-1">
              {pr.aiFixes.map((fix, i) => (
                <li key={i} className="text-sm text-ink-dim">
                  <code className="font-mono text-ink">{fix.files}</code> — {fix.summary}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
          <div className="flex flex-wrap items-center gap-4">
            <ScoreBadge score={pr.readinessScore} />
            <p className="font-mono text-sm text-ink-dim">{pr.findingCount} findings scanned</p>
          </div>
          <a
            href={pr.reportUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="whitespace-nowrap font-mono text-sm text-ink-dim underline hover:text-ink"
          >
            📊 View the full report →
          </a>
        </div>
      </div>
    </div>
  );
}
