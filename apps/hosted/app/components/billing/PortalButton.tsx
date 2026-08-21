"use client";

import { useState } from "react";

export function PortalButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function handleClick() {
    setLoading(true);
    setError(undefined);
    try {
      const response = await fetch("/api/billing/portal", { method: "POST", signal: AbortSignal.timeout(15_000) });
      const data = await response.json();
      if (!response.ok || !data.url) {
        setError(data.error ?? "Couldn't open the billing portal.");
        return;
      }
      window.location.href = data.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open the billing portal.");
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={handleClick}
        disabled={loading}
        className="self-start rounded-lg border border-border px-4 py-2 text-sm font-medium text-ink-dim transition-opacity enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
      >
        {loading ? "Opening…" : "Manage billing"}
      </button>
      {error && <p className="text-xs text-tier-red">{error}</p>}
    </div>
  );
}
