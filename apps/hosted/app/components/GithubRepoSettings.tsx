"use client";

import { useEffect, useState } from "react";
import type { GithubConnectionStatus } from "../lib/githubConnectionStatus";

interface LiveUrlSettingsProps {
  githubRepo: string;
  /** Prefill source when nothing's been saved yet — GitHub's repo "Website" field, if set. */
  homepage?: string;
}

type LiveUrlState =
  | { status: "loading" }
  | { status: "idle"; saved?: string }
  | { status: "saving"; saved?: string }
  | { status: "error"; message: string; saved?: string };

function LiveUrlSettings({ githubRepo, homepage }: LiveUrlSettingsProps) {
  const [owner, repo] = githubRepo.split("/");
  const [state, setState] = useState<LiveUrlState>({ status: "loading" });
  const [draft, setDraft] = useState("");

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    fetch(`/api/github/live-url?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`, { signal: AbortSignal.timeout(10_000) })
      .then((res) => res.json())
      .then((data: { liveUrl?: string | null; error?: string }) => {
        if (cancelled) return;
        if (data.error) {
          setState({ status: "error", message: data.error });
          return;
        }
        // Nothing saved yet — offer the repo's GitHub "Website" field as a
        // starting point rather than leaving the field blank, but this is
        // only a prefill: it isn't persisted until Save is clicked, so the
        // user can edit or clear it first.
        setDraft(data.liveUrl ?? homepage ?? "");
        setState({ status: "idle", saved: data.liveUrl ?? undefined });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error", message: "Couldn't load the saved live URL." });
      });
    return () => {
      cancelled = true;
    };
  }, [owner, repo, homepage]);

  async function handleSave() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    const saved = state.status === "idle" || state.status === "saving" || state.status === "error" ? state.saved : undefined;
    setState({ status: "saving", saved });
    try {
      const res = await fetch("/api/github/live-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner, repo, liveUrl: trimmed }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json();
      if (!res.ok) {
        setState({ status: "error", message: data.error ?? "Couldn't save that URL.", saved });
        return;
      }
      setState({ status: "idle", saved: trimmed });
    } catch {
      setState({ status: "error", message: "Couldn't save that URL.", saved });
    }
  }

  async function handleClear() {
    setState({ status: "saving" });
    try {
      const res = await fetch("/api/github/live-url", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner, repo }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json();
      if (!res.ok) {
        setState({ status: "error", message: data.error ?? "Couldn't clear that URL." });
        return;
      }
      setDraft("");
      setState({ status: "idle", saved: undefined });
    } catch {
      setState({ status: "error", message: "Couldn't clear that URL." });
    }
  }

  const saved = state.status === "idle" || state.status === "saving" || state.status === "error" ? state.saved : undefined;
  const dirty = draft.trim() !== (saved ?? "");
  const busy = state.status === "loading" || state.status === "saving";
  const isUnsavedPrefill = state.status === "idle" && !saved && Boolean(homepage) && draft === homepage;

  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3 text-xs">
      <span className="text-ink-dim">Live URL for automatic scans</span>
      <p className="text-ink-faint">Set once and every push to {githubRepo} will also run live checks against it, no manual scan needed.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="https://my-app.vercel.app"
          disabled={state.status === "loading"}
          className="min-w-0 flex-1 rounded-lg border border-border bg-bg px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green disabled:cursor-not-allowed disabled:opacity-60"
        />
        <button
          type="button"
          onClick={handleSave}
          disabled={busy || !dirty || !draft.trim()}
          className="rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-ink-dim transition-colors enabled:hover:border-tier-green enabled:hover:text-tier-green disabled:cursor-not-allowed disabled:opacity-40"
        >
          {state.status === "saving" ? "Saving…" : "Save"}
        </button>
        {saved && (
          <button
            type="button"
            onClick={handleClear}
            disabled={busy}
            className="rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-ink-dim transition-colors enabled:hover:border-tier-red enabled:hover:text-tier-red disabled:cursor-not-allowed disabled:opacity-40"
          >
            Clear
          </button>
        )}
      </div>
      {state.status === "error" && <p className="text-tier-red">{state.message}</p>}
      {isUnsavedPrefill && <p className="text-ink-faint">Prefilled from this repo&apos;s GitHub &quot;Website&quot; field — edit it or click Save to use it.</p>}
      {state.status === "idle" && state.saved && !dirty && <p className="text-tier-green">Scanning {state.saved} on every push.</p>}
    </div>
  );
}

type FixMode = "pr" | "issue";

interface FixModeSettingsProps {
  githubRepo: string;
}

type FixModeState =
  | { status: "loading" }
  | { status: "idle"; saved: FixMode }
  | { status: "saving"; saved?: FixMode }
  | { status: "error"; message: string; saved?: FixMode };

/**
 * Only affects the automated webhook-triggered flow — the manual "Open PR
 * with AI-generated fixes" dashboard button is a distinct, explicit
 * per-click action and ignores this setting entirely (see attemptAutoFixPR
 * in api/github/webhook/route.ts).
 */
function FixModeSettings({ githubRepo }: FixModeSettingsProps) {
  const [owner, repo] = githubRepo.split("/");
  const [state, setState] = useState<FixModeState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    fetch(`/api/github/fix-mode?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`, { signal: AbortSignal.timeout(10_000) })
      .then((res) => res.json())
      .then((data: { mode?: FixMode; error?: string }) => {
        if (cancelled) return;
        if (data.error || !data.mode) {
          setState({ status: "error", message: data.error ?? "Couldn't load the saved setting." });
          return;
        }
        setState({ status: "idle", saved: data.mode });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error", message: "Couldn't load the saved setting." });
      });
    return () => {
      cancelled = true;
    };
  }, [owner, repo]);

  async function handleChange(mode: FixMode) {
    const saved = state.status !== "loading" ? state.saved : undefined;
    if (saved === mode) return;
    setState({ status: "saving", saved });
    try {
      const res = await fetch("/api/github/fix-mode", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner, repo, mode }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json();
      if (!res.ok) {
        setState({ status: "error", message: data.error ?? "Couldn't save that.", saved });
        return;
      }
      setState({ status: "idle", saved: mode });
    } catch {
      setState({ status: "error", message: "Couldn't save that.", saved });
    }
  }

  const saved = state.status !== "loading" ? state.saved : undefined;
  const busy = state.status === "loading" || state.status === "saving";
  const radioName = `fix-mode-${githubRepo}`;

  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3 text-xs">
      <span className="text-ink-dim">On every push</span>
      <p className="text-ink-faint">Choose what happens automatically after each scan of {githubRepo}.</p>
      <div className="flex flex-col gap-2">
        <label className="flex cursor-pointer items-start gap-2">
          <input type="radio" name={radioName} checked={saved === "pr" || saved === undefined} disabled={busy} onChange={() => handleChange("pr")} className="mt-0.5" />
          <span>
            <span className="text-ink">Open a PR with fixes</span>
            <span className="block text-ink-faint">Auto-fixable findings applied directly; AI-generated fixes for eligible findings if you&apos;re subscribed.</span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2">
          <input type="radio" name={radioName} checked={saved === "issue"} disabled={busy} onChange={() => handleChange("issue")} className="mt-0.5" />
          <span>
            <span className="text-ink">File an issue with findings only</span>
            <span className="block text-ink-faint">No code changes, no pull request — just a description of what was found.</span>
          </span>
        </label>
      </div>
      {state.status === "error" && <p className="text-tier-red">{state.message}</p>}
    </div>
  );
}

/**
 * Self-contained: fetches its own connection status on mount and renders
 * nothing at all until it knows the visitor is actually connected. Used in
 * two places — the landing page's Hero (below the "Connect your GitHub"
 * button, so an already-connected visitor sees repo/live-URL management
 * instead of just a redundant connect prompt) and the account page — so
 * both stay in sync with exactly one implementation rather than two copies
 * of the same repo-picker/live-URL logic.
 */
interface GithubRepoSettingsProps {
  /**
   * Passed by the homepage (fetched server-side, see app/page.tsx) so this
   * skips its own fetch entirely — no client round-trip, no loading state.
   * Omitted on the account page, which still fetches its own on mount
   * exactly as before.
   */
  initialStatus?: GithubConnectionStatus;
}

export function GithubRepoSettings({ initialStatus }: GithubRepoSettingsProps = {}) {
  const [githubStatus, setGithubStatus] = useState<GithubConnectionStatus | undefined>(initialStatus);
  const [selectedGithubRepo, setSelectedGithubRepo] = useState<string | undefined>(() =>
    initialStatus?.connected && initialStatus.repos && initialStatus.repos.length > 0 ? initialStatus.repos[0].fullName : undefined,
  );

  useEffect(() => {
    if (initialStatus) return; // already have server-provided data (homepage) — nothing to fetch
    fetch("/api/github/repos", { signal: AbortSignal.timeout(10_000) })
      .then((res) => res.json())
      .then((data: GithubConnectionStatus) => {
        setGithubStatus(data);
        if (data.connected && data.repos && data.repos.length > 0) {
          setSelectedGithubRepo((prev) => prev ?? data.repos![0].fullName);
        }
      })
      .catch(() => setGithubStatus({ connected: false }));
  }, [initialStatus]);

  // Genuinely still checking — only reachable on the account page, which has
  // no server-provided initialStatus. An honest loading state instead of
  // rendering nothing, which read as "did this even load."
  if (githubStatus === undefined) {
    return <p className="text-xs text-ink-faint">Checking your GitHub connection…</p>;
  }

  if (!githubStatus.connected) return null;

  return (
    <div className="flex flex-col gap-1.5 text-sm">
      {githubStatus.repos && githubStatus.repos.length > 0 && (
        <select
          value={selectedGithubRepo ?? ""}
          onChange={(e) => setSelectedGithubRepo(e.target.value || undefined)}
          className="w-full rounded-lg border border-border bg-bg px-3 py-2 font-mono text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
        >
          <option value="">— none —</option>
          {githubStatus.repos.map((r) => (
            <option key={r.fullName} value={r.fullName}>
              {r.fullName}
              {r.private ? " (private)" : ""}
            </option>
          ))}
        </select>
      )}
      {(!githubStatus.repos || githubStatus.repos.length === 0) && (
        <p className="text-xs text-ink-faint">Connected, but no repositories are accessible yet — add one on GitHub to scan it.</p>
      )}
      {githubStatus.installationId && (
        <a
          href={`https://github.com/settings/installations/${githubStatus.installationId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="self-start text-xs text-ink-faint underline-offset-2 hover:text-tier-green hover:underline"
        >
          {githubStatus.repos && githubStatus.repos.length > 0 ? "Add or remove repos on GitHub" : "Add a repo on GitHub"} ↗
        </a>
      )}
      {githubStatus.error && <p className="text-xs text-tier-red">{githubStatus.error}</p>}
      {selectedGithubRepo && (
        <LiveUrlSettings
          key={selectedGithubRepo}
          githubRepo={selectedGithubRepo}
          homepage={githubStatus.repos?.find((r) => r.fullName === selectedGithubRepo)?.homepage}
        />
      )}
      {selectedGithubRepo && <FixModeSettings key={`fix-mode-${selectedGithubRepo}`} githubRepo={selectedGithubRepo} />}
    </div>
  );
}
