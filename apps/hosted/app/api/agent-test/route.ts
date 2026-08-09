import { NextResponse, type NextRequest } from "next/server";
import { checkUrlIsSafeToCrawl, localLaunchOptions, serverlessLaunchOptions, readRepoFromZip, ZipRejectedError } from "@readiness/scanner";
import { runAgentTestsAgainstUrl } from "@readiness/agent";
import { parseTrialState, serializeSigned, remainingRuns, TRIAL_COOKIE_NAME } from "../../lib/trialCookie";
import { logError, logWarn } from "../../lib/log";
import { checkRateLimit, getClientIp } from "../../lib/rateLimit";
import { hasValidBypassKey, OWNER_BYPASS_HEADER } from "../../lib/ownerBypass";
import { SESSION_COOKIE_NAME, getSessionAccount } from "../../lib/accounts";
import { getEntitlement, recordUsage } from "../../lib/entitlements";

// playwright-core's chromium.launch() needs real Node — never let this route
// get pulled onto the edge runtime.
export const runtime = "nodejs";
// An agent pass runs several sequential LLM calls (one planner call, then one
// automator call per step per flow) — inherently slower than a single crawl.
// Verify current Vercel limits before assuming a number here is safe; that's
// exactly the kind of assumption that turned out wrong once already this
// session (see /api/scan/route.ts's maxDuration comment).
export const maxDuration = 120;

const MAX_REQUEST_BYTES = 4.3 * 1024 * 1024;
const COST_CEILING_USD = 0.5;
// Checked only *between* flows (runAgainstUrl.ts), never mid-flow — once a
// flow starts it runs to completion (up to 15 steps), so this needs real
// margin under maxDuration for whichever flow is in progress when the clock
// runs out to finish, or Vercel hard-kills the function with no response at
// all instead of the graceful "time budget reached" result this is meant to
// produce. 90s leaves ~30s of that margin.
const DEADLINE_MS = 90_000;

// The trial cookie above is the friendly "3 free runs" UX, but it's
// trivially reset by clearing cookies or opening an incognito window — this
// IP-keyed limit is the actual backstop for the expensive (LLM-calling)
// path, and applies regardless of cookie state.
const RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };

export async function POST(request: NextRequest) {
  const bypassed = hasValidBypassKey(request.headers.get(OWNER_BYPASS_HEADER), process.env.OWNER_BYPASS_SECRET);

  // Cheapest possible rejection first — check the trial budget before
  // touching the body at all. Two independent buckets: the anonymous
  // 3-lifetime-run trial cookie (unchanged), and a signed-in account's
  // monthly subscription quota (new) — either having runs left is enough.
  // The trial bucket is preferred while it still has runs, so free/
  // anonymous usage never eats into a subscriber's paid quota by accident.
  const trialState = parseTrialState(request.cookies.get(TRIAL_COOKIE_NAME)?.value);
  const trialHasRuns = remainingRuns(trialState) > 0;

  const account = !trialHasRuns && !bypassed ? await getSessionAccount(request.cookies.get(SESSION_COOKIE_NAME)?.value) : undefined;
  const entitlement = account ? await getEntitlement(account.id) : undefined;
  const useAccountQuota = !trialHasRuns && entitlement !== undefined && entitlement.remaining.agent_test > 0;

  if (!bypassed && !trialHasRuns && !useAccountQuota) {
    return NextResponse.json(
      { error: "You've used your 3 free agent-test runs. Sign in and subscribe to a paid plan for more." },
      { status: 429 },
    );
  }

  const clientIp = getClientIp(request);
  if (!bypassed && !checkRateLimit(`agent-test:${clientIp}`, RATE_LIMIT).allowed) {
    logWarn("api/agent-test", "rate limited", { ip: clientIp });
    return NextResponse.json({ error: "Too many agent-test runs from this network — try again in a bit." }, { status: 429 });
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_REQUEST_BYTES) {
    return NextResponse.json({ error: "Upload too large." }, { status: 413 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch (err) {
    logWarn("api/agent-test", "invalid form data", err);
    return NextResponse.json({ error: "Invalid form data." }, { status: 400 });
  }

  const urlRaw = formData.get("url");
  const url = typeof urlRaw === "string" && urlRaw.trim() ? urlRaw.trim() : undefined;
  if (!url) {
    return NextResponse.json({ error: "Provide a URL to agent-test." }, { status: 400 });
  }

  const attested = formData.get("attested") === "true";

  const fileEntry = formData.get("file");
  const file = fileEntry instanceof File && fileEntry.size > 0 ? fileEntry : undefined;

  const guard = await checkUrlIsSafeToCrawl(url);
  if (!guard.allowed) {
    logWarn("api/agent-test", "url blocked by ssrf guard", { url, reason: guard.reason });
    return NextResponse.json({ error: `Can't agent-test that URL: ${guard.reason}` }, { status: 400 });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "Agent-testing isn't configured on this deployment." }, { status: 503 });
  }

  let repo: Awaited<ReturnType<typeof readRepoFromZip>>["repo"] | undefined;
  if (file) {
    const buf = Buffer.from(await file.arrayBuffer());
    try {
      const result = await readRepoFromZip(buf, file.name);
      repo = result.repo;
    } catch (err) {
      if (err instanceof ZipRejectedError) {
        logWarn("api/agent-test", "zip rejected", err.message);
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  }

  try {
    const { flowResults, totalSpentUsd } = await runAgentTestsAgainstUrl({
      baseUrl: url,
      repo,
      readOnly: !attested,
      costCeilingUsd: COST_CEILING_USD,
      chromiumLaunch: process.env.VERCEL ? await serverlessLaunchOptions() : await localLaunchOptions(),
      deadlineAt: Date.now() + DEADLINE_MS,
    });

    // Only burn a free run (or account-quota run) once a test actually
    // executed — a request rejected before this point (missing URL, SSRF,
    // exhausted trials, no API key) never gets here. A bypassed run touches
    // neither bucket. useAccountQuota was computed from trialHasRuns's
    // value *before* this run — that's the bucket that was actually
    // authorized, so it's the one that gets charged, regardless of whether
    // the trial cookie's count happens to look nonzero by now.
    const usedTrialBucket = !bypassed && !useAccountQuota;
    const nextState = usedTrialBucket
      ? { count: trialState.count + 1, firstSeen: trialState.count === 0 ? Date.now() : trialState.firstSeen }
      : trialState;
    if (useAccountQuota && account) {
      await recordUsage(account.id, "agent_test", totalSpentUsd);
    }

    const response = NextResponse.json({
      flowResults,
      readOnly: !attested,
      trialRunsRemaining: bypassed ? ("unlimited" as const) : remainingRuns(nextState),
    });
    if (usedTrialBucket) {
      response.cookies.set(TRIAL_COOKIE_NAME, serializeSigned(nextState), {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
        maxAge: 60 * 60 * 24 * 365,
      });
    }
    return response;
  } catch (err) {
    logError("api/agent-test", "agent test failed", err);
    const message = err instanceof Error ? err.message : "Agent test failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
