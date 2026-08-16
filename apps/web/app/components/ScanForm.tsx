"use client";

import { useState, type FormEvent } from "react";
import type { IntakeAnswers } from "@readiness/core";

export interface ScanParams {
  repoPath: string;
  url: string;
  fix: boolean;
  dryRun: boolean;
  agentTest: boolean;
  intake: IntakeAnswers;
}

// The scan-context questionnaire was removed (almost nobody filled it out,
// and only uptimeMonitoringConfigured ever drove any behavior — see
// deriveFindings.ts, which now always emits that finding regardless of any
// answer). This fixed payload keeps ScanParams' shape — and the server's
// already-defaulting parseIntake() — unchanged, with nothing left to edit.
const FIXED_INTAKE: IntakeAnswers = {
  usage: "public",
  monthOneScale: "unknown",
  sensitiveData: "unknown",
  uptimeMonitoringConfigured: false,
  source: "default-conservative",
};

export function ScanForm({ loading, onSubmit }: { loading: boolean; onSubmit: (params: ScanParams) => void }) {
  const [repoPath, setRepoPath] = useState("");
  const [url, setUrl] = useState("");
  const [fix, setFix] = useState(false);
  const [dryRun, setDryRun] = useState(true);
  const [agentTest, setAgentTest] = useState(false);

  const canSubmit = !loading && (repoPath.trim().length > 0 || url.trim().length > 0) && (!agentTest || repoPath.trim().length > 0);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (fix && !dryRun) {
      const confirmed = window.confirm(
        "This will write auto-fixable findings to the repo on disk (not a preview). Continue?",
      );
      if (!confirmed) return;
    }
    if (agentTest) {
      const confirmed = window.confirm(
        "This starts a local build of the repo and has an LLM click through a few flows in a real browser. It costs real API spend and can take a couple of minutes. Continue?",
      );
      if (!confirmed) return;
    }
    if (!canSubmit) return;
    onSubmit({
      repoPath: repoPath.trim(),
      url: url.trim(),
      fix,
      dryRun,
      agentTest,
      intake: FIXED_INTAKE,
    });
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
        <label className="flex items-center gap-2 text-ink-dim">
          <input
            type="checkbox"
            checked={agentTest}
            onChange={(e) => setAgentTest(e.target.checked)}
            className="h-4 w-4 accent-tier-yellow"
          />
          Agent-test real user flows
        </label>
      </div>

      {fix && !dryRun && (
        <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-3 py-2 text-xs text-tier-red">
          &quot;Preview only&quot; is off — scanning now will write fixes to the repo on disk. You&apos;ll get one more
          confirmation before that happens.
        </p>
      )}

      {agentTest && (
        <p className="rounded-lg border border-tier-yellow/40 bg-tier-yellow-dim px-3 py-2 text-xs text-tier-yellow">
          Requires a repo path and a server-side <code className="font-mono">ANTHROPIC_API_KEY</code>. Builds and starts
          the repo locally, then has an LLM click through a few flows in a real browser — costs real API spend and can
          take a couple of minutes. It only ever acts on the local server it starts, never against the URL above.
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
