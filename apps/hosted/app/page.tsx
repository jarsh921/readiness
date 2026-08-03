"use client";

import { useEffect, useState } from "react";
import { ScanForm, type ScanParams } from "./components/ScanForm";
import { ScoreBadge } from "./components/ScoreBadge";
import { PunchList } from "./components/PunchList";
import { SkippedChecks } from "./components/SkippedChecks";
import { HistoryPanel } from "./components/HistoryPanel";
import { AgentTestPanel } from "./components/AgentTestPanel";
import { loadHistory, saveHistoryEntry, clearHistory, type HistoryEntry, type ScanResponse } from "./lib/history";

export default function Home() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<ScanResponse | undefined>();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [lastParams, setLastParams] = useState<ScanParams | undefined>();

  useEffect(() => {
    setHistory(loadHistory());
  }, []);

  async function handleScan(params: ScanParams) {
    setLoading(true);
    setError(undefined);
    setLastParams(params);

    try {
      const body = new FormData();
      if (params.url) body.append("url", params.url);
      if (params.file) body.append("file", params.file);
      if (params.coverageReport) body.append("coverageReport", params.coverageReport);
      body.append("intake", JSON.stringify(params.intake));

      const response = await fetch("/api/scan", { method: "POST", body });

      const data = await response.json();
      if (!response.ok) {
        setError(data.error ?? "Scan failed.");
        setResult(undefined);
        return;
      }
      const scanResponse = data as ScanResponse;
      setResult(scanResponse);
      const target = [params.url, params.file?.name].filter(Boolean).join(" + ") || "scan";
      setHistory(saveHistoryEntry(target, scanResponse));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed.");
      setResult(undefined);
    } finally {
      setLoading(false);
    }
  }

  function handleSelectHistory(entry: HistoryEntry) {
    setError(undefined);
    setResult(entry.response);
  }

  function handleClearHistory() {
    clearHistory();
    setHistory([]);
  }

  const tierCounts = result
    ? result.findings.reduce(
        (acc, f) => {
          acc[f.remediationTier]++;
          return acc;
        },
        { green: 0, yellow: 0, red: 0 },
      )
    : undefined;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-12">
      <header className="flex flex-col gap-1">
        <h1 className="font-mono text-lg font-semibold text-ink">readiness</h1>
        <p className="text-sm text-ink-dim">Point it at a deployed URL and/or upload your project. Get a prioritized punch list, not a wall of noise.</p>
      </header>

      <ScanForm loading={loading} onSubmit={handleScan} />

      <HistoryPanel entries={history} onSelect={handleSelectHistory} onClear={handleClearHistory} />

      {error && <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-4 py-3 text-sm text-tier-red">{error}</p>}

      {loading && !result && <p className="text-sm text-ink-dim">Scanning — crawling your app in a real browser can take a bit…</p>}

      {result && (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center gap-4">
            <ScoreBadge score={result.readinessScore} />
            {tierCounts && (
              <p className="font-mono text-sm text-ink-dim">
                {result.findings.length} findings — <span className="text-tier-green">{tierCounts.green} auto-fix</span>,{" "}
                <span className="text-tier-yellow">{tierCounts.yellow} guided</span>, <span className="text-tier-red">{tierCounts.red} decision</span>
              </p>
            )}
          </div>

          {result.repoWarnings && result.repoWarnings.length > 0 && (
            <p className="rounded-lg border border-tier-yellow/40 bg-tier-yellow-dim px-4 py-3 text-xs text-tier-yellow">
              {result.repoWarnings.join(" ")}
            </p>
          )}

          <PunchList findings={result.findings} />

          <SkippedChecks skipped={result.skipped} />

          <AgentTestPanel url={lastParams?.url} file={lastParams?.file} />
        </div>
      )}
    </main>
  );
}
