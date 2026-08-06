import type { FlowResult } from "@readiness/agent";
import { AgentFlowResultsPanel } from "./AgentFlowResultsPanel";

export interface AgentTestResponse {
  flowResults: FlowResult[];
  readOnly: boolean;
  trialRunsRemaining: number | "unlimited";
}

export function AgentTestPanel({ loading, error, result }: { loading: boolean; error?: string; result?: AgentTestResponse }) {
  if (!loading && !error && !result) return null;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
      <div>
        <p className="text-sm font-medium text-ink">Agent-test results</p>
        <p className="mt-1 text-xs text-ink-faint">An LLM clicked through a few real user flows in a real browser and reported what actually works.</p>
      </div>

      {loading && <p className="text-sm text-ink-dim">Agent-testing — this can take a few minutes…</p>}

      {error && <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-3 py-2 text-xs text-tier-red">{error}</p>}

      {result && (
        <div className="flex flex-col gap-3">
          <p className="font-mono text-xs text-ink-faint">
            {result.readOnly ? "read-only mode" : "full capability (attested)"} —{" "}
            {result.trialRunsRemaining === "unlimited" ? "unlimited runs" : `${result.trialRunsRemaining} free run(s) left`}
          </p>
          <AgentFlowResultsPanel flowResults={result.flowResults} />
        </div>
      )}
    </div>
  );
}
