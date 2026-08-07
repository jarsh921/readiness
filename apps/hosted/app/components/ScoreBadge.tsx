function tierFor(score: number): { text: string; bg: string; border: string; label: string } {
  if (score >= 80) return { text: "text-tier-green", bg: "bg-tier-green-dim", border: "border-tier-green/40", label: "looking solid" };
  if (score >= 50) return { text: "text-tier-yellow", bg: "bg-tier-yellow-dim", border: "border-tier-yellow/40", label: "needs work" };
  return { text: "text-tier-red", bg: "bg-tier-red-dim", border: "border-tier-red/40", label: "not ready" };
}

export function ScoreBadge({ score, isExample }: { score: number; isExample?: boolean }) {
  const tier = tierFor(score);

  return (
    <div
      role="status"
      // The example badge is deliberately styled identically to a real
      // result (see exampleScan.ts) so sighted visitors get an accurate
      // preview — but that means a screen reader or an agent landing on
      // this element with no other context has no way to tell it apart
      // from an actual scan's own status element, which also uses this
      // exact same generic "Readiness score: N%, ..." label. Found live:
      // an agent test read this static example badge as if it were the
      // real result of the scan it had just run. The prefix disambiguates
      // without changing anything about how it looks.
      aria-label={`${isExample ? "Example — " : ""}Readiness score: ${score}%, ${tier.label}`}
      className={`flex items-center gap-4 rounded-xl border ${tier.border} ${tier.bg} px-6 py-4`}
    >
      <span className={`font-mono text-5xl font-semibold tabular-nums ${tier.text}`}>{score}%</span>
      <div className="flex flex-col">
        <span className="text-sm font-medium text-ink">readiness score</span>
        <span className="text-sm text-ink-dim">{tier.label}</span>
      </div>
    </div>
  );
}
