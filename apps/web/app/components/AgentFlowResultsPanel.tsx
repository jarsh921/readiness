import type { FlowResult } from "@readiness/agent";

const OUTCOME_LABEL: Record<FlowResult["outcome"], string> = {
  pass: "pass",
  fail: "fail",
  inconclusive: "inconclusive",
};

const OUTCOME_CLASS: Record<FlowResult["outcome"], string> = {
  pass: "border-tier-green text-tier-green bg-tier-green-dim",
  fail: "border-tier-red text-tier-red bg-tier-red-dim",
  inconclusive: "border-border text-ink-faint bg-surface-raised",
};

export function AgentFlowResultsPanel({
  flowResults,
  skippedReason,
}: {
  flowResults?: FlowResult[];
  skippedReason?: string;
}) {
  if (skippedReason) {
    return (
      <div className="rounded-lg border border-border bg-surface px-4 py-3 text-sm text-ink-faint">
        Agent flow tests skipped — {skippedReason}
      </div>
    );
  }

  if (!flowResults || flowResults.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium text-ink">Agent-tested flows</p>
      <ol className="flex flex-col gap-2">
        {flowResults.map((r, i) => (
          <li key={`${r.flow.name}-${i}`} className={`rounded-lg border-l-4 border-y border-r border-border bg-surface ${OUTCOME_CLASS[r.outcome].split(" ")[0]}`}>
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
                <span className={`rounded border px-1.5 py-0.5 font-mono text-xs ${OUTCOME_CLASS[r.outcome]}`}>{OUTCOME_LABEL[r.outcome]}</span>
                <span className="flex-1 truncate text-sm text-ink">{r.flow.name}</span>
                <span className="hidden shrink-0 font-mono text-xs text-ink-faint sm:inline">criticality {r.flow.criticality}</span>
                <svg className="h-4 w-4 shrink-0 text-ink-faint transition-transform group-open:rotate-90" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
                </svg>
              </summary>
              <div className="border-t border-border px-4 py-3 text-sm">
                <p className="text-ink-dim">{r.flow.description}</p>
                <p className="mt-2 text-ink">{r.reason}</p>
                {r.steps.length > 0 && (
                  <ol className="mt-3 flex flex-col gap-1 font-mono text-xs text-ink-faint">
                    {r.steps.map((s, stepIndex) => (
                      <li key={stepIndex}>
                        {stepIndex + 1}. {s.note}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </details>
          </li>
        ))}
      </ol>
    </div>
  );
}
