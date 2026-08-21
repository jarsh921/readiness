"use client";

import { useEffect, useState } from "react";
import { ScanForm, type ScanParams } from "./ScanForm";
import { ScoreBadge } from "./ScoreBadge";
import { PunchList } from "./PunchList";
import { SkippedChecks } from "./SkippedChecks";
import { HistoryPanel } from "./HistoryPanel";
import { AgentTestPanel, type AgentTestResponse } from "./AgentTestPanel";
import { CreateFixPrPanel } from "./CreateFixPrPanel";
import { Hero } from "./landing/Hero";
import { Pricing } from "./landing/Pricing";
import { SiteFooter } from "./landing/SiteFooter";
import type { PublicShowcasePr } from "../lib/showcasePr";
import type { GithubConnectionStatus } from "../lib/githubConnectionStatus";
import { loadHistory, saveHistoryEntry, updateHistoryEntryResponse, clearHistory, type HistoryEntry, type ScanResponse } from "../lib/history";
import { severityTier, effectiveSeverity } from "../lib/severity";
import { buildFeedbackMailto } from "../lib/feedback";
import { LLM_FIXABLE_CHECK_IDS } from "../lib/llmFixableCheckIds";
import { computeReadinessScore } from "@readiness/scoring";

// Set once via devtools: localStorage.setItem(OWNER_BYPASS_STORAGE_KEY, "<secret>")
// — matched server-side against OWNER_BYPASS_SECRET to skip the 3-free-run
// trial and IP rate limit on /api/agent-test for whoever holds the secret.
const OWNER_BYPASS_STORAGE_KEY = "readiness.ownerBypassKey";

interface HomeClientProps {
  /**
   * Fetched server-side in page.tsx and passed down as a prop rather than
   * fetched here on mount — the previous client-side fetch (ShowcasePr's own
   * useEffect) meant every single page load rendered the old static example
   * card first and swapped to the real one only once the fetch resolved, a
   * visible flash on anything slower than a warm CDN cache hit. Passing it
   * in already-resolved means the real PR (or the honest "nothing to show"
   * fallback) is there on first paint, no flash, no loading state needed.
   */
  initialShowcasePr: PublicShowcasePr | null;
  /** Same reasoning, same page.tsx source — see components/landing/GithubConnectCta.tsx and components/GithubRepoSettings.tsx. */
  initialGithubStatus: GithubConnectionStatus;
}

export function HomeClient({ initialShowcasePr, initialGithubStatus }: HomeClientProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<ScanResponse | undefined>();
  // Tracks which saved history entry (if any) `result` came from, so a
  // dismissal toggle can be written back to the right entry rather than
  // just the in-memory `result` — undefined for a scan just run this
  // session that hasn't been persisted as "selected" from history yet.
  const [currentHistoryEntryId, setCurrentHistoryEntryId] = useState<string | undefined>();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [lastParams, setLastParams] = useState<ScanParams | undefined>();
  const [githubConnectNotice, setGithubConnectNotice] = useState<{ kind: "success" | "error"; message: string } | undefined>();
  const [agentTestLoading, setAgentTestLoading] = useState(false);
  const [agentTestError, setAgentTestError] = useState<string | undefined>();
  const [agentTestResult, setAgentTestResult] = useState<AgentTestResponse | undefined>();

  useEffect(() => {
    setHistory(loadHistory());

    const params = new URLSearchParams(window.location.search);
    if (params.has("connected")) {
      setGithubConnectNotice({ kind: "success", message: "GitHub connected." });
      window.history.replaceState({}, "", window.location.pathname);
    } else if (params.has("connectError")) {
      const reason = params.get("connectError");
      const message =
        reason === "not-yours"
          ? "That installation doesn't belong to your GitHub account."
          : reason === "expired"
            ? "That connection attempt expired — try again."
            : reason === "no-installation"
              ? "GitHub didn't report an installation for your account — try connecting again."
              : reason === "ambiguous-installation"
                ? "SlopStopper is installed on more than one of your accounts — reconnect from github.com/settings/installations for the one you want."
                : "Couldn't connect GitHub — try again.";
      setGithubConnectNotice({ kind: "error", message });
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  async function handleScan(params: ScanParams) {
    setLoading(true);
    setError(undefined);
    setLastParams(params);
    setAgentTestError(undefined);
    setAgentTestResult(undefined);
    let scanSucceeded = false;

    try {
      const body = new FormData();
      if (params.url) body.append("url", params.url);
      if (params.file) body.append("file", params.file);
      if (params.coverageReport) body.append("coverageReport", params.coverageReport);
      if (params.githubRepo) body.append("githubRepo", params.githubRepo);
      body.append("intake", JSON.stringify(params.intake));

      // The route's own maxDuration is 60s — sit just above it so the
      // client never cuts off a request the server was still going to finish.
      const response = await fetch("/api/scan", { method: "POST", body, signal: AbortSignal.timeout(70_000) });

      const data = await response.json();
      if (!response.ok) {
        setError(data.error ?? "Scan failed.");
        setResult(undefined);
      } else {
        const scanResponse = data as ScanResponse;
        setResult(scanResponse);
        const target = [params.url, params.file?.name, params.githubRepo].filter(Boolean).join(" + ") || "scan";
        const nextHistory = saveHistoryEntry(target, scanResponse, params.githubRepo);
        setHistory(nextHistory);
        setCurrentHistoryEntryId(nextHistory[0]?.id);
        scanSucceeded = true;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed.");
      setResult(undefined);
    } finally {
      setLoading(false);
    }

    if (scanSucceeded && params.agentTest && params.url) {
      void runAgentTest(params);
    }
  }

  async function runAgentTest(params: ScanParams) {
    setAgentTestLoading(true);

    try {
      const body = new FormData();
      body.append("url", params.url!);
      if (params.file) body.append("file", params.file);
      body.append("attested", String(params.agentTestAttested));

      const bypassKey = window.localStorage.getItem(OWNER_BYPASS_STORAGE_KEY);
      // The route's own maxDuration is 120s — sit just above it, same
      // reasoning as the scan request above.
      const response = await fetch("/api/agent-test", {
        method: "POST",
        body,
        headers: bypassKey ? { "x-owner-bypass-key": bypassKey } : undefined,
        signal: AbortSignal.timeout(130_000),
      });
      const data = await response.json();

      if (!response.ok) {
        setAgentTestError(data.error ?? "Agent test failed.");
        return;
      }
      setAgentTestResult(data as AgentTestResponse);
    } catch (err) {
      setAgentTestError(err instanceof Error ? err.message : "Agent test failed.");
    } finally {
      setAgentTestLoading(false);
    }
  }

  function handleSelectHistory(entry: HistoryEntry) {
    setError(undefined);
    setResult(entry.response);
    setCurrentHistoryEntryId(entry.id);
  }

  function handleClearHistory() {
    clearHistory();
    setHistory([]);
    setCurrentHistoryEntryId(undefined);
  }

  function handleToggleDismiss(findingId: string) {
    // Only a GitHub-repo scan has a real owner/repo identity to persist
    // against server-side (see lib/dismissedFindings.ts) — a zip/URL scan
    // keeps the original browser-local-only behavior.
    const githubRepo = lastParams?.githubRepo;

    setResult((prev) => {
      if (!prev) return prev;
      const dismissed = new Set(prev.dismissedFindingIds ?? []);
      const wasDismissed = dismissed.has(findingId);
      if (wasDismissed) {
        dismissed.delete(findingId);
      } else {
        dismissed.add(findingId);
      }
      const next: ScanResponse = { ...prev, dismissedFindingIds: [...dismissed] };
      if (currentHistoryEntryId) {
        setHistory(updateHistoryEntryResponse(currentHistoryEntryId, next));
      }
      if (githubRepo) {
        const [owner, repo] = githubRepo.split("/");
        // Fire-and-forget — local state above already reflects the toggle;
        // a failed persist just means it could resurface on a future
        // automated scan, not a broken UI right now.
        fetch("/api/github/findings/dismiss", {
          method: wasDismissed ? "DELETE" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ owner, repo, findingId }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => {});
      }
      return next;
    });
  }

  const dismissedIds = new Set(result?.dismissedFindingIds ?? []);
  const activeFindings = result ? result.findings.filter((f) => !dismissedIds.has(f.id)) : [];
  // The score returned by /api/scan is the score AT SCAN TIME and is never
  // mutated — this is the score as of the user's current dismissals,
  // recomputed with the exact same formula the server used. The worst-case
  // ceiling is frozen at the ORIGINAL (pre-dismissal) finding count —
  // without that, dismissing a finding can lower the score instead of
  // raising it, since the ceiling itself shrinks along with the numerator.
  const displayScore = result ? computeReadinessScore(activeFindings, result.findings.length) : undefined;

  const severityCounts = result
    ? activeFindings.reduce(
        (acc, f) => {
          acc[severityTier(effectiveSeverity(f))]++;
          return acc;
        },
        { green: 0, yellow: 0, red: 0 },
      )
    : undefined;

  const fixAvailableCount = activeFindings.filter((f) => f.remediation.fixAvailable).length;
  // Findings the LLM-fix path could attempt — tracked separately from
  // fixAvailableCount (the free deterministic fixes) since a repo can have
  // zero of the latter but several of the former, and the fix-PR panel
  // needs to render for that case too, not just when a template fix exists.
  const llmFixableCount = activeFindings.filter((f) => LLM_FIXABLE_CHECK_IDS.has(f.checkId)).length;

  return (
    <main className="flex flex-col">

      <div className="mx-auto w-full max-w-5xl px-6">
        {githubConnectNotice && (
          <p
            className={
              githubConnectNotice.kind === "success"
                ? "mt-6 rounded-lg border border-tier-green/40 bg-tier-green-dim px-4 py-3 text-sm text-tier-green"
                : "mt-6 rounded-lg border border-tier-red/40 bg-tier-red-dim px-4 py-3 text-sm text-tier-red"
            }
          >
            {githubConnectNotice.message}
          </p>
        )}

        <Hero initialShowcasePr={initialShowcasePr} initialGithubStatus={initialGithubStatus} />
        <Pricing />
      </div>

      <div id="scan" className="mx-auto flex w-full max-w-3xl scroll-mt-8 flex-col gap-8 border-t border-border px-6 py-14">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-semibold text-ink">Test a project</h2>
          <p className="text-sm text-ink-dim">A one-time check — upload code, point at a live URL, or both. Nothing gets connected.</p>
        </div>

        <ScanForm loading={loading} onSubmit={handleScan} />

        <HistoryPanel entries={history} onSelect={handleSelectHistory} onClear={handleClearHistory} />

        {error && <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-4 py-3 text-sm text-tier-red">{error}</p>}

        {loading && !result && <p className="text-sm text-ink-dim">Scanning — crawling your app in a real browser can take a bit…</p>}

        {result && (
          <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-center gap-4">
              <ScoreBadge score={displayScore ?? result.readinessScore} />
              {severityCounts && (
                <p className="font-mono text-sm text-ink-dim">
                  {activeFindings.length} findings — <span className="text-tier-red">{severityCounts.red} critical</span>,{" "}
                  <span className="text-tier-yellow">{severityCounts.yellow} moderate</span>,{" "}
                  <span className="text-tier-green">{severityCounts.green} low</span>
                  {dismissedIds.size > 0 && <span className="text-ink-faint"> ({dismissedIds.size} dismissed)</span>}
                </p>
              )}
            </div>

            {result.repoWarnings && result.repoWarnings.length > 0 && (
              <p className="rounded-lg border border-tier-yellow/40 bg-tier-yellow-dim px-4 py-3 text-xs text-tier-yellow">
                {result.repoWarnings.join(" ")}
              </p>
            )}

            <PunchList findings={result.findings} dismissedIds={dismissedIds} onToggleDismiss={handleToggleDismiss} />

            <SkippedChecks skipped={result.skipped} />

            <CreateFixPrPanel githubRepo={lastParams?.githubRepo} fixAvailableCount={fixAvailableCount} llmFixableCount={llmFixableCount} />

            <AgentTestPanel loading={agentTestLoading} error={agentTestError} result={agentTestResult} />

            <p className="text-center text-xs text-ink-faint">
              Something look off, or have feedback on this scan?{" "}
              <a
                href={buildFeedbackMailto(
                  `Scan target: ${[lastParams?.url, lastParams?.file?.name, lastParams?.githubRepo].filter(Boolean).join(" + ") || "n/a"}\nReadiness score: ${result.readinessScore}%\n\nFeedback:\n`,
                )}
                className="text-ink-dim underline-offset-2 hover:underline"
              >
                Let us know
              </a>
              .
            </p>
          </div>
        )}
      </div>

      <SiteFooter />
    </main>
  );
}
