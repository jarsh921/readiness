"use client";

import { useEffect, useState } from "react";
import { ScanForm, type ScanParams } from "./components/ScanForm";
import { ScoreBadge } from "./components/ScoreBadge";
import { PunchList } from "./components/PunchList";
import { SkippedChecks } from "./components/SkippedChecks";
import { UncoveredProjectsPanel } from "./components/UncoveredProjectsPanel";
import { FixResultsPanel } from "./components/FixResultsPanel";
import { AgentFlowResultsPanel } from "./components/AgentFlowResultsPanel";
import { HistoryPanel } from "./components/HistoryPanel";
import { loadHistory, saveHistoryEntry, clearHistory, type HistoryEntry, type ScanResponse } from "./lib/history";

export default function Home() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<ScanResponse | undefined>();
  const [lastDryRun, setLastDryRun] = useState(true);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    setHistory(loadHistory());
  }, []);

  async function handleScan(params: ScanParams) {
    setLoading(true);
    setError(undefined);
    setLastDryRun(params.dryRun);

    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repoPath: params.repoPath || undefined,
          url: params.url || undefined,
          fix: params.fix,
          dryRun: params.dryRun,
          agentTest: params.agentTest,
          intake: params.intake,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        setError(data.error ?? "Scan failed.");
        setResult(undefined);
        return;
      }
      const scanResponse = data as ScanResponse;
      setResult(scanResponse);

      const target = [params.repoPath, params.url].filter(Boolean).join(" + ") || "scan";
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
        <p className="text-sm text-ink-dim">Point it at a repo and/or a live URL. Get a prioritized punch list, not a wall of noise.</p>
      </header>

      <ScanForm loading={loading} onSubmit={handleScan} />

      <HistoryPanel entries={history} onSelect={handleSelectHistory} onClear={handleClearHistory} />

      {error && <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-4 py-3 text-sm text-tier-red">{error}</p>}

      {loading && !result && <p className="text-sm text-ink-dim">Scanning — this can take a bit longer with a live URL crawl…</p>}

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

          <UncoveredProjectsPanel uncoveredProjects={result.uncoveredProjects} />

          {result.fixResults && <FixResultsPanel fixResults={result.fixResults} dryRun={lastDryRun} />}

          <AgentFlowResultsPanel flowResults={result.agentFlowResults} skippedReason={result.agentTestSkippedReason} />

          <PunchList findings={result.findings} />

          <SkippedChecks skipped={result.skipped} />
        </div>
      )}
    </main>
  );
}
