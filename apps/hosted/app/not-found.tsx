export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <span className="font-mono text-sm font-semibold text-ink">SlopStopper</span>
      <h1 className="text-xl font-semibold text-ink">Page not found.</h1>
      <p className="max-w-md text-sm text-ink-dim">
        There&apos;s nothing at this URL — it may have moved, or the link you followed was wrong.
      </p>
      <div className="flex items-center gap-3 pt-2">
        <a
          href="/"
          className="rounded-lg border border-tier-green/40 bg-tier-green-dim px-4 py-2 text-sm font-medium text-tier-green transition-opacity hover:opacity-80"
        >
          Back home
        </a>
      </div>
    </main>
  );
}
