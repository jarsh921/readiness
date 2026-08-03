"use client";

import { useState } from "react";
import type { FlowResult } from "@readiness/agent";
import { AgentFlowResultsPanel } from "./AgentFlowResultsPanel";

interface AgentTestResponse {
  flowResults: FlowResult[];
  readOnly: boolean;
  trialRunsRemaining: number;
}

export function AgentTestPanel({ url, file }: { url?: string; file?: File }) {
  const [attested, setAttested] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<AgentTestResponse | undefined>();
  const [exhausted, setExhausted] = useState(false);

  if (!url) return null;

  async function handleRun() {
    setLoading(true);
    setError(undefined);

    try {
      const body = new FormData();
      body.append("url", url!);
      if (file) body.append("file", file);
      body.append("attested", String(attested));

      const response = await fetch("/api/agent-test", { method: "POST", body });
      const data = await response.json();

      if (response.status === 429) {
        setExhausted(true);
        setError(data.error ?? "You've used your free agent-test runs.");
        return;
      }
      if (!response.ok) {
        setError(data.error ?? "Agent test failed.");
        return;
      }

      setResult(data as AgentTestResponse);
      if ((data as AgentTestResponse).trialRunsRemaining <= 0) setExhausted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Agent test failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
      <div>
        <p className="text-sm font-medium text-ink">Agent-test this site (experimental)</p>
        <p className="mt-1 text-xs text-ink-faint">
          An LLM clicks through a few real user flows in a real browser and reports what actually works — 3 free runs, then bring your own setup.
        </p>
      </div>

      <label className="flex items-start gap-2 text-xs text-ink-dim">
        <input type="checkbox" checked={attested} onChange={(e) => setAttested(e.target.checked)} className="mt-0.5 h-4 w-4 accent-tier-yellow" />
        <span>
          I own this site and authorize test actions against it — allows filling out and submitting forms. Unchecked (default) is read-only: it will
          click around and check pages, but never fill out or submit anything.
        </span>
      </label>

      <button
        type="button"
        onClick={handleRun}
        disabled={loading || exhausted}
        className="self-start rounded-lg border border-tier-yellow/40 bg-tier-yellow-dim px-4 py-2 text-sm font-medium text-tier-yellow transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
      >
        {loading ? "Testing…" : "Agent-test this site"}
      </button>

      {error && <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-3 py-2 text-xs text-tier-red">{error}</p>}

      {result && (
        <div className="flex flex-col gap-3">
          <p className="font-mono text-xs text-ink-faint">
            {result.readOnly ? "read-only mode" : "full capability (attested)"} — {result.trialRunsRemaining} free run(s) left
          </p>
          <AgentFlowResultsPanel flowResults={result.flowResults} />
        </div>
      )}
    </div>
  );
}
