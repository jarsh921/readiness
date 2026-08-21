"use client";

import { useEffect } from "react";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // console.error alone only reaches this browser's own devtools, never
    // us — best-effort report it back to the server so a real user's crash
    // actually shows up in our logs instead of leaving zero trace.
    fetch("/api/client-error", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: error.message,
        stack: error.stack,
        digest: error.digest,
        url: window.location.href,
      }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  }, [error]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <span className="font-mono text-sm font-semibold text-ink">SlopStopper</span>
      <h1 className="text-xl font-semibold text-ink">Something went wrong.</h1>
      <p className="max-w-md text-sm text-ink-dim">
        That wasn&apos;t supposed to happen. Try again — if it keeps failing, let us know what you were doing.
      </p>
      <div className="flex items-center gap-3 pt-2">
        <button
          onClick={() => reset()}
          className="rounded-lg border border-tier-green/40 bg-tier-green-dim px-4 py-2 text-sm font-medium text-tier-green transition-opacity hover:opacity-80"
        >
          Try again
        </button>
        <a href="/" className="rounded-lg border border-border px-4 py-2 text-sm text-ink-dim transition-colors hover:border-tier-green hover:text-tier-green">
          Back home
        </a>
      </div>
    </main>
  );
}
