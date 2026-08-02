"use client";

import { useState, type FormEvent } from "react";
import type { IntakeAnswers } from "@readiness/core";

export interface ScanParams {
  repoPath: string;
  url: string;
  fix: boolean;
  dryRun: boolean;
  intake: IntakeAnswers;
}

// Same conservative defaults the CLI's --yes flag uses — biased toward
// flagging more, not less, when a question is left unanswered.
const CONSERVATIVE_DEFAULTS: Omit<IntakeAnswers, "source"> = {
  description: "",
  usage: "public",
  monthOneScale: "unknown",
  sensitiveData: "unknown",
  uptimeMonitoringConfigured: false,
};

export function ScanForm({ loading, onSubmit }: { loading: boolean; onSubmit: (params: ScanParams) => void }) {
  const [repoPath, setRepoPath] = useState("");
  const [url, setUrl] = useState("");
  const [fix, setFix] = useState(false);
  const [dryRun, setDryRun] = useState(true);
  const [intake, setIntake] = useState<Omit<IntakeAnswers, "source">>(CONSERVATIVE_DEFAULTS);
  const [intakeTouched, setIntakeTouched] = useState(false);

  const canSubmit = !loading && (repoPath.trim().length > 0 || url.trim().length > 0);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (fix && !dryRun) {
      const confirmed = window.confirm(
        "This will write auto-fixable findings to the repo on disk (not a preview). Continue?",
      );
      if (!confirmed) return;
    }
    if (!canSubmit) return;
    onSubmit({
      repoPath: repoPath.trim(),
      url: url.trim(),
      fix,
      dryRun,
      intake: {
        ...intake,
        description: intake.description?.trim() || undefined,
        source: intakeTouched ? "interactive" : "default-conservative",
      },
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

      <details className="rounded-lg border border-border" onToggle={() => setIntakeTouched(true)}>
        <summary className="cursor-pointer list-none px-3 py-2 text-sm text-ink-dim">
          Context questions <span className="text-ink-faint">— optional, sharpens a couple of findings</span>
        </summary>
        <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-ink-dim">What does this app let someone do, in one sentence?</span>
            <input
              type="text"
              value={intake.description ?? ""}
              onChange={(e) => setIntake((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="e.g. lets users track expenses and split bills with friends"
              className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Who uses this?</span>
              <select
                value={intake.usage}
                onChange={(e) => setIntake((prev) => ({ ...prev, usage: e.target.value as IntakeAnswers["usage"] }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="public">Strangers / the general public</option>
                <option value="private">Just me or my team</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Expected users in month one</span>
              <select
                value={intake.monthOneScale}
                onChange={(e) => setIntake((prev) => ({ ...prev, monthOneScale: e.target.value as IntakeAnswers["monthOneScale"] }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="<100">Under 100</option>
                <option value="hundreds">Hundreds</option>
                <option value="thousands+">Thousands or more</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Health, financial, gov-ID, or children&apos;s data involved?</span>
              <select
                value={String(intake.sensitiveData)}
                onChange={(e) => setIntake((prev) => ({ ...prev, sensitiveData: parseTriState(e.target.value) }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Uptime monitoring already set up?</span>
              <select
                value={String(intake.uptimeMonitoringConfigured)}
                onChange={(e) => setIntake((prev) => ({ ...prev, uptimeMonitoringConfigured: parseTriState(e.target.value) }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>
          </div>
        </div>
      </details>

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
          &quot;Preview only&quot; is off — scanning now will write fixes to the repo on disk. You&apos;ll get one more
          confirmation before that happens.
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

function parseTriState(value: string): boolean | "unknown" {
  if (value === "true") return true;
  if (value === "false") return false;
  return "unknown";
}
