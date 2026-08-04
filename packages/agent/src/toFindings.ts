import type { Finding, Severity } from "@readiness/core";
import type { FlowResult } from "./types.js";

const CRITICALITY_SEVERITY: Record<"low" | "medium" | "high", Severity> = {
  low: 4,
  medium: 6,
  high: 10,
};

// Model-judged, not deterministically detected — reflect that in confidence
// rather than claiming the same certainty as a static check.
const AGENT_JUDGMENT_CONFIDENCE = 0.6;

/** Only `fail` results become findings — `pass` and `inconclusive` are not evidence of a bug. */
export function toFindings(flowResults: FlowResult[]): Finding[] {
  return flowResults.filter((r) => r.outcome === "fail").map(toFinding);
}

function toFinding(result: FlowResult): Finding {
  const slug = slugify(result.flow.name);
  const stepsSummary = result.steps.map((s, i) => `${i + 1}. ${s.note}`).join("\n");

  return {
    id: `functional.agent-flow:${slug}`,
    checkId: "functional.agent-flow",
    domain: "functional",
    title: `Agent-tested flow failed: ${result.flow.name}`,
    detail: `${result.flow.description}\n\nThe agent judged this flow as failed: ${result.reason}`,
    severity: CRITICALITY_SEVERITY[result.flow.criticality],
    confidence: AGENT_JUDGMENT_CONFIDENCE,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: `Reproduce "${result.flow.name}" starting at ${result.flow.startingPath} and check the step where it broke.`,
      fixAvailable: false,
      guidance: stepsSummary || undefined,
    },
    locator: { url: result.flow.startingPath },
  };
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}
