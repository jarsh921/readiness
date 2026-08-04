export function ProblemSection() {
  return (
    <section className="flex flex-col gap-4 border-t border-border py-14 sm:py-16">
      <p className="font-mono text-xs tracking-wide text-ink-faint">why this exists</p>
      <h2 className="max-w-xl text-2xl font-semibold text-ink">AI-generated code looks finished. That&apos;s the problem.</h2>
      <div className="flex max-w-xl flex-col gap-3 text-sm leading-relaxed text-ink-dim">
        <p>
          &ldquo;Does this work&rdquo; and &ldquo;is this ready for strangers to use&rdquo; are different questions — and only the first one
          shows up when you hit preview. The gaps are invisible right up until they aren&apos;t.
        </p>
        <p>
          A Stripe key sitting in the client bundle. A database table with no row-level security. An unhandled error that takes down
          the whole app for every visitor at once, not just one. None of these show up as a red squiggly line in your editor. All of
          them show up in an incident.
        </p>
      </div>
    </section>
  );
}
