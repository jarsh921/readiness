import { NextResponse } from "next/server";
import { runScan, applyFixes, type FixResult } from "@readiness/scanner";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";
import { runAgentTests, toFindings, type FlowResult } from "@readiness/agent";
import type { IntakeAnswers } from "@readiness/core";

// Playwright's chromium.launch() and node:fs need real Node — never let this
// route get pulled onto the edge runtime.
export const runtime = "nodejs";

interface ScanRequestBody {
  repoPath?: string;
  url?: string;
  fix?: boolean;
  dryRun?: boolean;
  agentTest?: boolean;
  intake?: Partial<IntakeAnswers>;
}

const USAGE_VALUES: IntakeAnswers["usage"][] = ["public", "private", "unknown"];
const SCALE_VALUES: IntakeAnswers["monthOneScale"][] = ["<100", "hundreds", "thousands+", "unknown"];

function parseIntake(raw: Partial<IntakeAnswers> | undefined): IntakeAnswers {
  return {
    description: typeof raw?.description === "string" && raw.description.trim() ? raw.description.trim() : undefined,
    usage: USAGE_VALUES.includes(raw?.usage as IntakeAnswers["usage"]) ? (raw!.usage as IntakeAnswers["usage"]) : "public",
    monthOneScale: SCALE_VALUES.includes(raw?.monthOneScale as IntakeAnswers["monthOneScale"])
      ? (raw!.monthOneScale as IntakeAnswers["monthOneScale"])
      : "unknown",
    sensitiveData: raw?.sensitiveData === true || raw?.sensitiveData === false ? raw.sensitiveData : "unknown",
    uptimeMonitoringConfigured:
      raw?.uptimeMonitoringConfigured === true || raw?.uptimeMonitoringConfigured === false
        ? raw.uptimeMonitoringConfigured
        : false,
    source: raw?.source === "interactive" ? "interactive" : "default-conservative",
  };
}

export async function POST(request: Request) {
  let body: ScanRequestBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const repoPath = typeof body.repoPath === "string" && body.repoPath.trim() ? body.repoPath.trim() : undefined;
  const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
  const fix = Boolean(body.fix);
  const dryRun = Boolean(body.dryRun);
  const agentTest = Boolean(body.agentTest);
  const intakeAnswers = parseIntake(body.intake);

  if (!repoPath && !url) {
    return NextResponse.json({ error: "Provide at least a repo path or a URL." }, { status: 400 });
  }
  if (fix && !repoPath) {
    return NextResponse.json({ error: "Provide a repo path to apply fixes — there's no write target for a URL-only scan." }, { status: 400 });
  }

  try {
    const result = await runScan({
      repoPath,
      url,
      // yes:true is the fallback path — intakeAnswers (always supplied by
      // ScanForm) takes precedence and skips it entirely. Both ultimately
      // avoid @clack/prompts, which can't run inside a browser request.
      yes: true,
      intakeAnswers,
      fix,
      dryRun,
      format: "json",
      sort: "risk",
    });

    let findings = result.findings;
    let agentFlowResults: FlowResult[] | undefined;
    let agentTestSkippedReason: string | undefined;

    if (agentTest) {
      if (!repoPath) {
        agentTestSkippedReason = "requires a repo path — there's no local server to start for a URL-only scan.";
      } else if (!process.env.ANTHROPIC_API_KEY) {
        agentTestSkippedReason = "requires ANTHROPIC_API_KEY to be set on the server running this dashboard.";
      } else {
        try {
          agentFlowResults = await runAgentTests({ repoRoot: repoPath });
          findings = [...findings, ...toFindings(agentFlowResults)];
        } catch (err) {
          agentTestSkippedReason = err instanceof Error ? err.message : "Agent test pass did not complete.";
        }
      }
    }

    const ranked = rankByRiskReductionPerEffort(findings, { sort: "risk" });
    const readinessScore = computeReadinessScore(ranked);

    let fixResults: FixResult[] | undefined;
    if (fix && repoPath) {
      fixResults = await applyFixes(result.findings, { repoRoot: repoPath, dryRun });
    }

    return NextResponse.json({
      readinessScore,
      findings: ranked,
      skipped: result.skipped,
      uncoveredProjects: result.uncoveredProjects,
      fixResults,
      agentFlowResults,
      agentTestSkippedReason,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scan failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
