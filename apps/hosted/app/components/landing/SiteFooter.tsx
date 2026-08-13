import { buildFeedbackMailto } from "../../lib/feedback";

export function SiteFooter() {
  return (
    <footer className="border-t border-border py-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-2 px-6 text-xs text-ink-faint sm:flex-row sm:items-center sm:justify-between">
        <p>SlopStopper — free to scan, no account required.</p>
        <div className="flex items-center gap-4">
          <a href={buildFeedbackMailto()} className="text-ink-dim underline-offset-2 hover:underline">
            Found a bug? Have feedback?
          </a>
          <a href="#scan" className="text-ink-dim underline-offset-2 hover:underline">
            Scan your app
          </a>
          <a href="/privacy" className="text-ink-dim underline-offset-2 hover:underline">
            Privacy
          </a>
          <a href="/terms" className="text-ink-dim underline-offset-2 hover:underline">
            Terms
          </a>
          <a href="/sales-policy" className="text-ink-dim underline-offset-2 hover:underline">
            Sales &amp; Refunds
          </a>
        </div>
      </div>
    </footer>
  );
}
