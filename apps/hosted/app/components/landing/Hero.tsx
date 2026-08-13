import { ScoreBadge } from "../ScoreBadge";
import { PunchList } from "../PunchList";
import { GithubRepoSettings } from "../GithubRepoSettings";
import { GithubConnectCta } from "./GithubConnectCta";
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
        <h1 className="text-3xl font-semibold leading-tight text-ink sm:text-4xl">
          SlopStopper
          <br />
          automatically verifies security, functionality, reliability, observability, and accessibility of your app
          on every push.
        </h1>
        <p className="text-base leading-relaxed text-ink-dim">
          Static checks read your code, your live URL is crawled, an AI agent tests your site, and PRs are
          automatically opened with fixes.
        </p>
        <div className="flex flex-col items-start gap-2 pt-1">
          <GithubConnectCta />
          <GithubRepoSettings />
        </div>
      </div>

      <div className="flex flex-col gap-3">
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
