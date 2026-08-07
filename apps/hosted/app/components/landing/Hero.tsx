import { ScoreBadge } from "../ScoreBadge";
import { PunchList } from "../PunchList";
import { EXAMPLE_FINDINGS, EXAMPLE_SCORE } from "../../lib/exampleScan";
import { severityTier, effectiveSeverity } from "../../lib/severity";

export function Hero() {
  const severityCounts = EXAMPLE_FINDINGS.reduce(
    (acc, f) => {
      acc[severityTier(effectiveSeverity(f))]++;
      return acc;
    },
    { green: 0, yellow: 0, red: 0 },
  );

  return (
    <section className="flex flex-col gap-10 py-16 sm:py-20">
      <div className="flex flex-col gap-4">
        <h1 className="text-3xl font-semibold leading-tight text-ink sm:text-4xl">Ship AI apps with confidence.</h1>
        <div className="flex flex-col gap-2 text-base leading-relaxed text-ink-dim">
          <p>AI agents build your app but they don&apos;t always verify everything needed before launch.</p>
          <p>A single overlooked issue can damage user trust, expose sensitive data, or bring down your application.</p>
          <p>
            Automatically verify security, functionality, reliability, observability, and accessibility,
             in one comprehensive scan.
          </p>
          <p>
            Static checks read your code, your live URL is crawled, and an AI agent tests your site.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <a
            href="#scan"
            className="rounded-lg border border-tier-green/40 bg-tier-green-dim px-5 py-2.5 text-sm font-medium text-tier-green transition-opacity hover:opacity-90"
          >
            Scan your app — free
          </a>
          <span className="text-ink-faint">No account. No install. Fast results.</span>
        </div>
      </div>

      {/*
        Structurally hidden from the agent's own page-state extraction (see
        pageState.ts's data-agent-exclude check), not just labeled — the
        "Example — " accessible-name prefix on ScoreBadge/PunchList below
        was meant to stop the agent from citing this static demo content as
        evidence of its own scan's result, but that only works if the model
        reliably reads and respects the label every time. Found live, more
        than once: it doesn't always. Excluding the whole section from
        extraction removes the failure mode at the source instead of
        depending on the model's judgment.
      */}
      <div data-agent-exclude="true" className="flex flex-col gap-3">
        <p className="font-mono text-ink-faint">example scan results</p>
        <div className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-4">
            <ScoreBadge score={EXAMPLE_SCORE} isExample />
            <p className="font-mono text-sm text-ink-dim">
              {EXAMPLE_FINDINGS.length} findings — <span className="text-tier-red">{severityCounts.red} critical</span>,{" "}
              <span className="text-tier-yellow">{severityCounts.yellow} moderate</span>,{" "}
              <span className="text-tier-green">{severityCounts.green} low</span>
            </p>
          </div>
          <PunchList findings={EXAMPLE_FINDINGS} isExample />
        </div>
      </div>
    </section>
  );
}
