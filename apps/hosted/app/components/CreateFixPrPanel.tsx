"use client";

import { useState } from "react";

interface CreateFixPrResponse {
  opened: boolean;
  reused?: boolean;
  prUrl?: string;
  reason?: string;
  filesChanged?: string[];
}

export function CreateFixPrPanel({ githubRepo, fixAvailableCount }: { githubRepo?: string; fixAvailableCount: number }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<CreateFixPrResponse | undefined>();

  if (!githubRepo || fixAvailableCount === 0) return null;

  const [owner, repo] = githubRepo.split("/");

  async function handleOpenPr() {
    setLoading(true);
    setError(undefined);
    setResult(undefined);

    try {
      const response = await fetch("/api/github/create-fix-pr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner, repo }),
      });
      const data = await response.json();

      if (!response.ok) {
        setError(data.error ?? "Couldn't open a fix PR.");
        return;
      }
      setResult(data as CreateFixPrResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open a fix PR.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
      <div>
        <p className="text-sm font-medium text-ink">Open a PR with the auto-fixes</p>
        <p className="mt-1 text-xs text-ink-faint">
          Opens a real pull request on <span className="font-mono">{githubRepo}</span> with {fixAvailableCount} safe, file-level fix{fixAvailableCount === 1 ? "" : "es"} — review and merge it yourself.
        </p>
      </div>

      <button
        type="button"
        onClick={handleOpenPr}
        disabled={loading}
        className="self-start rounded-lg border border-tier-green/40 bg-tier-green-dim px-4 py-2 text-sm font-medium text-tier-green transition-opacity enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
      >
        {loading ? "Opening PR…" : `Open PR with ${fixAvailableCount} auto-fix${fixAvailableCount === 1 ? "" : "es"}`}
      </button>

      {error && <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-3 py-2 text-xs text-tier-red">{error}</p>}

      {result?.prUrl && (
        <p
          className={
            result.opened
              ? "rounded-lg border border-tier-green/40 bg-tier-green-dim px-3 py-2 text-xs text-tier-green"
              : "rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs text-ink-dim"
          }
        >
          {result.opened ? "Opened " : "Already open: "}
          <a href={result.prUrl} target="_blank" rel="noreferrer" className="underline">
            {result.prUrl}
          </a>
        </p>
      )}

      {result && !result.prUrl && (
        <p className="rounded-lg border border-tier-yellow/40 bg-tier-yellow-dim px-3 py-2 text-xs text-tier-yellow">{result.reason}</p>
      )}
    </div>
  );
}
