interface DomainInfo {
  name: string;
  examples: string[];
}

const DOMAINS: DomainInfo[] = [
  { name: "Security", examples: ["Secrets exposed in client code", "Missing headers (CSP, HSTS)", "No row-level security policy"] },
  { name: "Reliability", examples: ["No error boundary", "N+1 database query in a loop", "No CI pipeline"] },
  { name: "Observability", examples: ["No error monitoring configured", "No uptime monitoring"] },
  { name: "Functional", examples: ["Broken links", "Zero test coverage", "Forms with no validation"] },
  { name: "Accessibility", examples: ["Images missing alt text", "Unlabeled form inputs"] },
];

export function ChecksSection() {
  return (
    <section className="flex flex-col gap-6 border-t border-border py-14 sm:py-16">
      <div className="flex flex-col gap-2">
        <p className="font-mono text-xs tracking-wide text-ink-faint">what gets checked</p>
        <h2 className="text-2xl font-semibold text-ink">Five domains, real findings</h2>
        <p className="max-w-xl text-sm text-ink-dim">Static checks read your code, a real browser crawls your live URL. Every finding names the actual file or page, not a generic category.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {DOMAINS.map((domain) => (
          <div key={domain.name} className="rounded-xl border border-border bg-surface p-4">
            <p className="text-sm font-medium text-ink">{domain.name}</p>
            <ul className="mt-2 flex flex-col gap-1">
              {domain.examples.map((ex) => (
                <li key={ex} className="text-xs text-ink-dim">
                  {ex}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
