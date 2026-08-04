interface DomainInfo {
  name: string;
  examples: string[];
}

const DOMAINS: DomainInfo[] = [
  { name: "Security", examples: ["Exposed secrets", "Missing headers (CSP, HSTS)", "No row-level security policy"] },
  { name: "Functionality", examples: ["Broken links", "Incomplete test coverage", "Forms missing validation"] },
  { name: "Reliability", examples: ["No error boundary", "N+1 database query in a loop", "No CI pipeline"] },
  { name: "Observability", examples: ["No error monitoring", "No uptime monitoring"] },
  { name: "Accessibility", examples: ["Images missing alt text", "Unlabeled form inputs"] },
];

export function ChecksSection() {
  return (
    <section className="flex flex-col gap-6 border-t border-border py-14 sm:py-16">
      <div className="flex flex-col gap-2">
        <h2 className="text-2xl font-semibold text-ink">Five domains, real findings</h2>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {DOMAINS.map((domain) => (
          <div key={domain.name} className="rounded-xl border border-border bg-surface p-3">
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
