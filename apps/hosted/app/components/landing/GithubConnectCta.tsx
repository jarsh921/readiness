"use client";

import { useEffect, useState } from "react";

/**
 * Self-contained, same pattern as GithubRepoSettings: fetches its own
 * connection status on mount and renders nothing until it knows, to avoid
 * ever flashing the "connect" CTA at a visitor who's already connected.
 */
export function GithubConnectCta() {
  const [connected, setConnected] = useState<boolean | undefined>();

  useEffect(() => {
    fetch("/api/github/repos")
      .then((res) => res.json())
      .then((data: { connected: boolean }) => setConnected(data.connected))
      .catch(() => setConnected(false));
  }, []);

  if (connected === undefined) return null;

  if (connected) {
    return <p className="text-sm font-medium text-tier-green">Your GitHub is already connected.</p>;
  }

  return (
    <>
      <a
        href="/api/github/connect"
        className="rounded-lg border border-tier-green/40 bg-tier-green-dim px-5 py-2.5 text-sm font-medium text-tier-green transition-opacity hover:opacity-90"
      >
        Connect your GitHub for free
      </a>
      <a href="#scan" className="text-sm text-ink-faint underline-offset-2 hover:text-ink-dim hover:underline">
        Prefer to test a project first?
      </a>
    </>
  );
}
