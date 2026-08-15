import { NextResponse, type NextRequest } from "next/server";
import { verifyGithubWebhookSignature } from "../../../lib/githubWebhook";
import { logWarn } from "../../../lib/log";

export const runtime = "nodejs";

// GitHub Marketplace's own webhook — separate secret, separate signing key
// from the GitHub App's regular event webhook (api/github/webhook/route.ts).
// Required by GitHub for Marketplace listing approval ("Apps must have
// webhook events set up to notify the publisher of any plan changes or
// cancellations"). With only a single Free plan and no GitHub-native
// billing (Pro/Team upgrades happen via Stripe on theslopstopper.com, not
// through Marketplace's own purchase flow), there's no subscription state
// to actually sync here — this just needs to exist, verify, and log, so a
// future paid Marketplace plan has a real place to plug real sync logic
// into instead of needing a new route built from scratch.
interface MarketplacePurchaseEvent {
  action: string;
  effective_date?: string;
  sender?: { login?: string };
  marketplace_purchase?: {
    account?: { login?: string; type?: string };
    plan?: { name?: string };
  };
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyGithubWebhookSignature(rawBody, signature, process.env.GITHUB_MARKETPLACE_WEBHOOK_SECRET)) {
    logWarn("api/github/marketplace-webhook", "signature verification failed");
    return NextResponse.json({ error: "invalid signature" }, { status: 400 });
  }

  let payload: MarketplacePurchaseEvent;
  try {
    payload = JSON.parse(rawBody);
  } catch (err) {
    logWarn("api/github/marketplace-webhook", "invalid JSON body", err);
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  logWarn("api/github/marketplace-webhook", `${payload.action} — ${payload.marketplace_purchase?.account?.login ?? "unknown account"}`, {
    plan: payload.marketplace_purchase?.plan?.name,
    accountType: payload.marketplace_purchase?.account?.type,
    effectiveDate: payload.effective_date,
  });

  return NextResponse.json({ ok: true });
}
