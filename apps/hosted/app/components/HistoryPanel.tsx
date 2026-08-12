"use client";

import type { HistoryEntry } from "../lib/history";
import { OpenFixPrButton } from "./OpenFixPrButton";

function relativeTime(timestamp: number): string {
  const seconds = Math.round((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function scoreClass(score: number): string {
  if (score >= 80) return "text-tier-green";
  if (score >= 50) return "text-tier-yellow";
  return "text-tier-red";
}

export function HistoryPanel({
  entries,
  onSelect,
  onClear,
}: {
  entries: HistoryEntry[];
  onSelect: (entry: HistoryEntry) => void;
  onClear: () => void;
}) {
  if (entries.length === 0) return null;

  return (
    <details className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between text-ink-dim">
        <span>Your scan history ({entries.length}) — this browser only</span>
      </summary>
      <ul className="mt-2 flex flex-col gap-1">
        {entries.map((entry) => {
          const [owner, repo] = entry.githubRepo?.split("/") ?? [];
          return (
            <li key={entry.id} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onSelect(entry)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded px-2 py-1.5 text-left hover:bg-surface-raised"
              >
                <span className={`font-mono text-xs tabular-nums ${scoreClass(entry.response.readinessScore)}`}>
                  {entry.response.readinessScore}%
                </span>
                <span className="flex-1 truncate font-mono text-xs text-ink">{entry.target}</span>
                <span className="shrink-0 text-xs text-ink-faint">{relativeTime(entry.timestamp)}</span>
              </button>
              {/* Not nested inside the select button above — a button can't
                  contain another interactive button without breaking click
                  handling. Only offered when this scan actually targeted a
                  connected GitHub repo (owner/repo, not a URL/zip scan) and
                  has findings to act on. */}
              {owner && repo && entry.response.findings.length > 0 && <OpenFixPrButton owner={owner} repo={repo} />}
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={onClear} className="mt-2 cursor-pointer text-xs text-ink-faint underline decoration-dotted hover:text-ink-dim">
        Clear history
      </button>
    </details>
  );
}
