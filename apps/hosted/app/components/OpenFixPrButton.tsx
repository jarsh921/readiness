"use client";

import { useState } from "react";

interface CreateFixPrResponse {
  opened: boolean;
  reused?: boolean;
  prUrl?: string;
  reason?: string;
  error?: string;
}

type Status =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "linked"; prUrl: string; reused: boolean }
  | { state: "none"; reason?: string }
  | { state: "error"; message: string };

/**
 * Compact per-row counterpart to CreateFixPrPanel.tsx, for the account
 * page's "Recent scans" list — that list only stores an aggregate
 * findings summary, not the full findings array CreateFixPrPanel needs to
 * know up front whether anything's fixable, so this always renders and
 * lets the server's own response say so instead. Deterministic fixes only
 * (no AI-fix checkbox) to keep a list row compact — the full panel with
 * that option is still on the manual scan results page.
 */
export function OpenFixPrButton({ owner, repo }: { owner: string; repo: string }) {
  const [status, setStatus] = useState<Status>({ state: "idle" });

  async function handleClick() {
    setStatus({ state: "loading" });

    try {
      // Same route/maxDuration reasoning as CreateFixPrPanel.tsx.
      const response = await fetch("/api/github/create-fix-pr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner, repo, includeLlmFixes: false }),
        signal: AbortSignal.timeout(310_000),
      });

      // Same non-JSON-response guard as CreateFixPrPanel.tsx — a platform-
      // level failure (function timeout, gateway error) returns HTML/text,
      // not JSON.
      const raw = await response.text();
      let data: CreateFixPrResponse;
      try {
        data = JSON.parse(raw);
      } catch {
        setStatus({
          state: "error",
          message: response.ok ? "Unexpected response — try again." : `Request failed (${response.status}) — try again.`,
        });
        return;
      }

      if (!response.ok) {
        setStatus({ state: "error", message: data.error ?? "Couldn't open a fix PR." });
        return;
      }
      if (data.prUrl) {
        setStatus({ state: "linked", prUrl: data.prUrl, reused: Boolean(data.reused) });
      } else {
        setStatus({ state: "none", reason: data.reason });
      }
    } catch (err) {
      setStatus({ state: "error", message: err instanceof Error ? err.message : "Couldn't open a fix PR." });
    }
  }

  if (status.state === "linked") {
    return (
      <a href={status.prUrl} target="_blank" rel="noreferrer" className="text-xs text-tier-green underline underline-offset-2">
        {status.reused ? "PR already open" : "PR opened"}
      </a>
    );
  }

  if (status.state === "none") {
    return <span className="text-xs text-ink-faint">{status.reason ?? "Nothing auto-fixable right now"}</span>;
  }

  if (status.state === "error") {
    return (
      <button type="button" onClick={handleClick} className="text-xs text-tier-red underline underline-offset-2">
        {status.message} — retry
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={status.state === "loading"}
      className="shrink-0 rounded border border-border bg-surface-raised px-2 py-1 text-xs text-ink-dim transition-colors enabled:hover:border-tier-green enabled:hover:text-tier-green disabled:cursor-not-allowed disabled:opacity-50"
    >
      {status.state === "loading" ? "Opening…" : "Open PR with fixes"}
    </button>
  );
}
