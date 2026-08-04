const STEPS = [
  {
    n: "01",
    title: "Connect",
    body: "Paste a live URL, upload a zip, or connect a GitHub repo. Use any combination — a URL alone won't see your source, a repo alone won't see your live site.",
  },
  {
    n: "02",
    title: "Scan",
    body: "A real headless browser crawls your pages while static checks parse your code. Nothing here is a rubber stamp — every finding is a real match against your actual app.",
  },
  {
    n: "03",
    title: "Fix",
    body: "A punch list ranked by risk-reduction-per-effort, not raw severity — so the easy wins that matter most surface first. Some fixes apply themselves, as a real pull request you review and merge.",
  },
];

export function HowItWorks() {
  return (
    <section className="flex flex-col gap-6 border-t border-border py-14 sm:py-16">
      <div className="flex flex-col gap-2">
        <p className="font-mono text-xs tracking-wide text-ink-faint">how it works</p>
        <h2 className="text-2xl font-semibold text-ink">Three steps, no setup</h2>
      </div>
      <div className="grid gap-6 sm:grid-cols-3">
        {STEPS.map((step) => (
          <div key={step.n} className="flex flex-col gap-2">
            <span className="font-mono text-xs text-ink-faint">{step.n}</span>
            <p className="text-sm font-medium text-ink">{step.title}</p>
            <p className="text-sm leading-relaxed text-ink-dim">{step.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
