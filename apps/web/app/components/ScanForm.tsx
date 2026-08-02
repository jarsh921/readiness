"use client";

import { useState, type FormEvent } from "react";

export interface ScanParams {
  repoPath: string;
  url: string;
  fix: boolean;
  dryRun: boolean;
}

export function ScanForm({ loading, onSubmit }: { loading: boolean; onSubmit: (params: ScanParams) => void }) {
  const [repoPath, setRepoPath] = useState("");
  const [url, setUrl] = useState("");
  const [fix, setFix] = useState(false);
  const [dryRun, setDryRun] = useState(true);

  const canSubmit = !loading && (repoPath.trim().length > 0 || url.trim().length > 0);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit({ repoPath: repoPath.trim(), url: url.trim(), fix, dryRun });
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-ink-dim">Repo path</span>
          <input
            type="text"
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
            placeholder="D:\Repos\my-app"
            className="rounded-lg border border-border bg-bg px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-faint focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
          />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-ink-dim">Deployed URL</span>
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://my-app.vercel.app"
            className="rounded-lg border border-border bg-bg px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-faint focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <label className="flex items-center gap-2 text-ink-dim">
          <input type="checkbox" checked={fix} onChange={(e) => setFix(e.target.checked)} className="h-4 w-4 accent-tier-green" />
          Apply safe auto-fixes
        </label>
        <label className={`flex items-center gap-2 ${fix ? "text-ink-dim" : "text-ink-faint"}`}>
          <input
            type="checkbox"
            checked={dryRun}
            disabled={!fix}
            onChange={(e) => setDryRun(e.target.checked)}
            className="h-4 w-4 accent-tier-yellow disabled:opacity-40"
          />
          Preview only (dry run)
        </label>
      </div>

      {fix && !dryRun && (
        <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-3 py-2 text-xs text-tier-red">
          &quot;Preview only&quot; is off — scanning now will write fixes to the repo on disk.
        </p>
      )}

      <button
        type="submit"
        disabled={!canSubmit}
        className="self-start rounded-lg border border-tier-green/40 bg-tier-green-dim px-4 py-2 text-sm font-medium text-tier-green transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
      >
        {loading ? "Scanning…" : "Scan"}
      </button>
    </form>
  );
}
