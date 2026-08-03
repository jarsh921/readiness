import { NextResponse } from "next/server";
import { runScan, checkUrlIsSafeToCrawl, localLaunchOptions, serverlessLaunchOptions } from "@readiness/scanner";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";
import type { IntakeAnswers } from "@readiness/core";

// playwright-core's chromium.launch() needs real Node — never let this route
// get pulled onto the edge runtime.
export const runtime = "nodejs";
// A crawl + full check pass comfortably exceeds the default 10s limit —
// requires at least a Pro-tier Vercel plan to actually take effect.
export const maxDuration = 60;

interface ScanRequestBody {
  url?: string;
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

  const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
  if (!url) {
    return NextResponse.json({ error: "Provide a URL to scan." }, { status: 400 });
  }

  // This is the untrusted, public-facing entry point — unlike apps/web
  // (trusted operator, own machine), anyone can submit any URL here, so this
  // is the one place in the whole codebase that must reject requests aimed
  // at internal services or cloud metadata endpoints before ever launching a
  // browser at the target.
  const guard = await checkUrlIsSafeToCrawl(url);
  if (!guard.allowed) {
    return NextResponse.json({ error: `Can't scan that URL: ${guard.reason}` }, { status: 400 });
  }

  const intakeAnswers = parseIntake(body.intake);

  try {
    const result = await runScan({
      url,
      // yes:true is the fallback path — intakeAnswers (always supplied by
      // ScanForm) takes precedence and skips it entirely. Both ultimately
      // avoid @clack/prompts, which can't run inside a browser request.
      yes: true,
      intakeAnswers,
      fix: false,
      dryRun: true,
      format: "json",
      sort: "risk",
      // Vercel sets VERCEL=1 in every deployed function automatically — this
      // isn't a trust boundary (it never changes what the route is allowed
      // to read/do), just which Chromium binary to point at: @sparticuz's
      // Linux-only build in production, a normally-installed local one for
      // `next dev` on any platform (including this Windows dev machine).
      chromiumLaunch: process.env.VERCEL ? await serverlessLaunchOptions() : await localLaunchOptions(),
    });

    const ranked = rankByRiskReductionPerEffort(result.findings, { sort: "risk" });
    const readinessScore = computeReadinessScore(ranked);

    return NextResponse.json({
      readinessScore,
      findings: ranked,
      skipped: result.skipped,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scan failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
