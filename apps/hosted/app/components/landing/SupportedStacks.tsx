const ECOSYSTEMS = [
  { label: "JavaScript / TypeScript", detail: "npm" },
  { label: "Python", detail: "pip" },
  { label: "Java", detail: "Maven" },
];

export function SupportedStacks() {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-4 text-xs">
      <p className="text-ink-dim">
        Live checks — security headers, CORS, broken links, forms, accessibility — run against{" "}
        <span className="text-ink">any URL</span>, regardless of stack.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ink-faint">Code checks (zip upload or GitHub) currently support:</span>
        {ECOSYSTEMS.map((eco) => (
          <span key={eco.label} className="rounded-full border border-border bg-surface-raised px-2.5 py-1 font-mono text-ink-dim">
            {eco.label} <span className="text-ink-faint">({eco.detail})</span>
          </span>
        ))}
      </div>
    </div>
  );
}
