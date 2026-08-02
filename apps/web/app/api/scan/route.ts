import { NextResponse } from "next/server";
import { runScan, applyFixes, type FixResult } from "@readiness/scanner";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";

// Playwright's chromium.launch() and node:fs need real Node — never let this
// route get pulled onto the edge runtime.
export const runtime = "nodejs";

interface ScanRequestBody {
  repoPath?: string;
  url?: string;
  fix?: boolean;
  dryRun?: boolean;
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
      // The CLI's interactive intake (~5 questions) can't run in a browser
      // request — always use the conservative defaults. Findings this
      // affects (mainly the uptime-monitoring note) already account for
      // that in their confidence.
      yes: true,
      fix,
      dryRun,
      format: "json",
      sort: "risk",
    });

    const ranked = rankByRiskReductionPerEffort(result.findings, { sort: "risk" });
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
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scan failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
