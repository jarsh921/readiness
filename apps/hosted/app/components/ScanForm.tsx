"use client";

import { useState, type FormEvent } from "react";
import type { IntakeAnswers } from "@readiness/core";

export interface ScanParams {
  url: string;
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
  const [url, setUrl] = useState("");
  const [intake, setIntake] = useState<Omit<IntakeAnswers, "source">>(CONSERVATIVE_DEFAULTS);
  const [intakeTouched, setIntakeTouched] = useState(false);

  const canSubmit = !loading && url.trim().length > 0;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit({
      url: url.trim(),
      intake: {
        ...intake,
        description: intake.description?.trim() || undefined,
        source: intakeTouched ? "interactive" : "default-conservative",
      },
    });
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5">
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
