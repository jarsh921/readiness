import { NextResponse, type NextRequest } from "next/server";
import {
  runScan,
  checkUrlIsSafeToCrawl,
  localLaunchOptions,
  serverlessLaunchOptions,
  readRepoFromZip,
  ZipRejectedError,
  withOverlayFiles,
  readRepoFromGitHub,
  GitHubRepoFetchError,
  mintInstallationToken,
} from "@readiness/scanner";
import { rankByRiskReductionPerEffort, computeReadinessScore } from "@readiness/scoring";
import type { IntakeAnswers, RepoHandle } from "@readiness/core";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../../lib/githubInstallCookie";
import { getDismissedFindingIds } from "../../lib/dismissedFindings";
import { logError, logWarn } from "../../lib/log";
import { checkRateLimit, getClientIp } from "../../lib/rateLimit";

// playwright-core's chromium.launch() needs real Node — never let this route
// get pulled onto the edge runtime.
export const runtime = "nodejs";
// A cold Chromium launch + a multi-page crawl + the full check pass can
// take a while — 60s gives headroom over Vercel's traditional serverless
// default. Under Fluid Compute (on by default for new projects as of
// mid-2026), Hobby's own ceiling is 300s, so this does NOT require Pro —
// verify current limits at https://vercel.com/docs/functions/limitations
// before assuming otherwise, since Vercel's tiers/defaults do change.
export const maxDuration = 60;

// Vercel's Serverless Functions / Next.js Route Handlers have a hard,
// non-configurable 4.5MB request body limit — reject cheaply before even
// parsing the body when the client is honest about content-length. The
// real enforcement is inside readRepoFromZip itself (this header can be
// absent or wrong), but rejecting early here avoids wasted work.
const MAX_REQUEST_BYTES = 4.3 * 1024 * 1024;

// This route launches a real headless browser against any user-supplied
// URL — unlike /api/agent-test it has no LLM cost to gate on, but the
// compute cost and third-party-crawling potential still need a ceiling now
// that this is public. Generous enough for legitimate iterative testing.
const RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };

// Fallback only — if the uploaded zip already contains one of these at its
// conventional path, readRepoFromZip's own allowlist picks it up automatically
// with no manual upload needed at all. This field is just for the cases that
// can't cover: no zip at all, or a zip that deliberately excludes coverage/.
// A filename-only upload has no directory info, so this can only recover the
// conventional single-module path for each format.
const COVERAGE_REPORT_CONVENTIONAL_PATH: Record<string, string> = {
  "coverage-summary.json": "coverage/coverage-summary.json",
  "coverage-final.json": "coverage/coverage-final.json",
  "coverage.json": "coverage.json",
  "jacoco.xml": "target/site/jacoco/jacoco.xml",
};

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

export async function POST(request: NextRequest) {
  // Diagnostic only — TEMPORARY, to find where a slow-site scan's wall time
  // actually goes (crawl budget vs. cold Chromium extraction vs. everything
  // else). Remove once answered. See crawler.ts for the matching in-crawl
  // timing.
  const requestStart = Date.now();
  const clientIp = getClientIp(request);
  if (!checkRateLimit(`scan:${clientIp}`, RATE_LIMIT).allowed) {
    logWarn("api/scan", "rate limited", { ip: clientIp });
    return NextResponse.json({ error: "Too many scans from this network — try again in a bit." }, { status: 429 });
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_REQUEST_BYTES) {
    return NextResponse.json({ error: "Upload too large." }, { status: 413 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch (err) {
    logWarn("api/scan", "invalid form data", err);
    return NextResponse.json({ error: "Invalid form data." }, { status: 400 });
  }

  const urlRaw = formData.get("url");
  const url = typeof urlRaw === "string" && urlRaw.trim() ? urlRaw.trim() : undefined;

  const fileEntry = formData.get("file");
  const file = fileEntry instanceof File && fileEntry.size > 0 ? fileEntry : undefined;

  const githubRepoRaw = formData.get("githubRepo");
  const githubRepo = typeof githubRepoRaw === "string" && githubRepoRaw.trim() ? githubRepoRaw.trim() : undefined;

  if (!url && !file && !githubRepo) {
    return NextResponse.json({ error: "Provide a URL, a zipped project, and/or a connected GitHub repo to scan." }, { status: 400 });
  }
  // Exactly one project source, not both — a zip and a GitHub repo can't
  // both be scanned in one request, and silently preferring one over the
  // other would waste whichever upload got discarded with no explanation.
  if (file && githubRepo) {
    return NextResponse.json({ error: "Provide either an uploaded project or a GitHub repo, not both." }, { status: 400 });
  }

  const intakeRaw = formData.get("intake");
  let intakeParsed: Partial<IntakeAnswers> | undefined;
  if (typeof intakeRaw === "string") {
    try {
      intakeParsed = JSON.parse(intakeRaw);
    } catch {
      intakeParsed = undefined;
    }
  }
  const intakeAnswers = parseIntake(intakeParsed);

  let repo: RepoHandle | undefined;
  let repoWarnings: string[] | undefined;
  // Only set for a GitHub-repo scan — the server-persisted dismissal list
  // (see lib/dismissedFindings.ts) only applies there, since it's keyed by
  // a real owner/repo identity a zip/URL scan doesn't have.
  let dismissedOwnerRepo: { owner: string; repo: string } | undefined;
  if (file) {
    const buf = Buffer.from(await file.arrayBuffer());
    try {
      const result = await readRepoFromZip(buf, file.name);
      repo = result.repo;
      if (result.warnings.length > 0) repoWarnings = result.warnings;
    } catch (err) {
      if (err instanceof ZipRejectedError) {
        logWarn("api/scan", "zip rejected", err.message);
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  }

  if (githubRepo) {
    const [owner, repoName] = githubRepo.split("/");
    if (!owner || !repoName) {
      return NextResponse.json({ error: `Invalid GitHub repo "${githubRepo}" — expected "owner/repo".` }, { status: 400 });
    }

    const installState = parseGithubInstall(request.cookies.get(GITHUB_INSTALL_COOKIE_NAME)?.value);
    if (!installState) {
      return NextResponse.json({ error: "GitHub isn't connected (or the connection expired) — reconnect and try again." }, { status: 400 });
    }

    const appId = process.env.GITHUB_APP_ID;
    const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
    if (!appId || !privateKey) {
      return NextResponse.json({ error: "GitHub scanning isn't configured on this deployment." }, { status: 503 });
    }

    try {
      const { token } = await mintInstallationToken({ appId, privateKey, installationId: installState.installationId });
      const result = await readRepoFromGitHub(token, owner, repoName);
      repo = result.repo;
      if (result.warnings.length > 0) repoWarnings = result.warnings;
      dismissedOwnerRepo = { owner, repo: repoName };
    } catch (err) {
      if (err instanceof GitHubRepoFetchError) {
        logWarn("api/scan", "github repo fetch rejected", err.message);
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  }

  const coverageReportEntry = formData.get("coverageReport");
  const coverageReportFile = coverageReportEntry instanceof File && coverageReportEntry.size > 0 ? coverageReportEntry : undefined;
  if (coverageReportFile) {
    const conventionalPath = COVERAGE_REPORT_CONVENTIONAL_PATH[coverageReportFile.name];
    if (!conventionalPath) {
      return NextResponse.json(
        {
          error: `Unrecognized coverage report filename "${coverageReportFile.name}" — expected one of: ${Object.keys(COVERAGE_REPORT_CONVENTIONAL_PATH).join(", ")}.`,
        },
        { status: 400 },
      );
    }
    if (!repo) {
      return NextResponse.json({ error: "A coverage report requires a project zip to cross-reference it against." }, { status: 400 });
    }
    repo = withOverlayFiles(repo, { [conventionalPath]: await coverageReportFile.text() });
  }

  if (url) {
    // This is the untrusted, public-facing entry point — unlike apps/web
    // (trusted operator, own machine), anyone can submit any URL here, so
    // this is the one place in the whole codebase that must reject requests
    // aimed at internal services or cloud metadata endpoints before ever
    // launching a browser at the target.
    const guard = await checkUrlIsSafeToCrawl(url);
    if (!guard.allowed) {
      logWarn("api/scan", "url blocked by ssrf guard", { url, reason: guard.reason });
      return NextResponse.json({ error: `Can't scan that URL: ${guard.reason}` }, { status: 400 });
    }
  }

  try {
    const chromiumLaunch = url ? (process.env.VERCEL ? await serverlessLaunchOptions() : await localLaunchOptions()) : undefined;
    logWarn("api/scan", "timing: chromium launch options ready", { elapsedMs: Date.now() - requestStart });

    const result = await runScan({
      url,
      repo,
      // yes:true is the fallback path — intakeAnswers (always supplied by
      // ScanForm) takes precedence and skips it entirely. Both ultimately
      // avoid @clack/prompts, which can't run inside a browser request.
      yes: true,
      intakeAnswers,
      fix: false,
      dryRun: true,
      format: "json",
      sort: "risk",
      chromiumLaunch,
    });
    logWarn("api/scan", "timing: runScan complete", { elapsedMs: Date.now() - requestStart });

    const ranked = rankByRiskReductionPerEffort(result.findings, { sort: "risk" });
    const readinessScore = computeReadinessScore(ranked);

    // Seeded from the server's own record, not left empty — a finding
    // confirmed "no change needed" on a past scan of this repo stays
    // dismissed on a fresh one too, not just within one browser's history
    // entry. The client still owns filtering/scoring/rendering exactly as
    // before; this only changes what dismissedFindingIds starts as.
    const dismissedFindingIds = dismissedOwnerRepo
      ? [...(await getDismissedFindingIds(dismissedOwnerRepo.owner, dismissedOwnerRepo.repo))]
      : [];
    logWarn("api/scan", "timing: response ready", { elapsedMs: Date.now() - requestStart });

    return NextResponse.json({
      readinessScore,
      findings: ranked,
      skipped: result.skipped,
      repoWarnings,
      dismissedFindingIds,
    });
  } catch (err) {
    logError("api/scan", "scan failed", err);
    const message = err instanceof Error ? err.message : "Scan failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
