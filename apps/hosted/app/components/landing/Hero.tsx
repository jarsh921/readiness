import { ScoreBadge } from "../ScoreBadge";
import { PunchList } from "../PunchList";
import { EXAMPLE_FINDINGS, EXAMPLE_SCORE } from "../../lib/exampleScan";

export function Hero() {
  const tierCounts = EXAMPLE_FINDINGS.reduce(
    (acc, f) => {
      acc[f.remediationTier]++;
      return acc;
    },
    { green: 0, yellow: 0, red: 0 },
  );

  return (
    <section className="flex flex-col gap-10 py-16 sm:py-20">
      <div className="flex max-w-2xl flex-col gap-5">
        <p className="font-mono text-xs tracking-wide text-ink-faint">production-readiness scanner for AI-built apps</p>
        <h1 className="text-3xl font-semibold leading-tight text-ink sm:text-4xl">
          It compiles. It deploys. <span className="text-ink-dim">Is it actually ready?</span>
        </h1>
        <p className="text-base leading-relaxed text-ink-dim">
          Claude, Cursor, Lovable, and v0 are very good at writing code that runs. They&apos;re not as good at the things a senior
          engineer checks before anything goes live — auth, secrets, error handling, monitoring. StopSlop finds those gaps and hands
          you a prioritized punch list, not a wall of noise.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <a
            href="#scan"
            className="rounded-lg border border-tier-green/40 bg-tier-green-dim px-5 py-2.5 text-sm font-medium text-tier-green transition-opacity hover:opacity-90"
          >
            Scan your app — free
          </a>
          <span className="text-xs text-ink-faint">No account. No install. Results in under a minute.</span>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <p className="font-mono text-xs text-ink-faint">example scan · a typical AI-built SaaS starter</p>
        <div className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-4">
            <ScoreBadge score={EXAMPLE_SCORE} />
            <p className="font-mono text-sm text-ink-dim">
              {EXAMPLE_FINDINGS.length} findings — <span className="text-tier-green">{tierCounts.green} auto-fix</span>,{" "}
              <span className="text-tier-yellow">{tierCounts.yellow} guided</span>, <span className="text-tier-red">{tierCounts.red} decision</span>
            </p>
          </div>
          <PunchList findings={EXAMPLE_FINDINGS} />
        </div>
      </div>
    </section>
  );
}
