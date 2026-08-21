import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, getSessionAccount } from "../../../lib/accounts";
import { getStripeCustomerId } from "../../../lib/entitlements";
import { stripe } from "../../../lib/stripe";
import { logError } from "../../../lib/log";
import { checkRateLimit, getClientIp } from "../../../lib/rateLimit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const account = await getSessionAccount(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  if (!account) {
    return NextResponse.json({ error: "Sign in by connecting a GitHub repo first." }, { status: 401 });
  }

  const rateLimit = checkRateLimit(`billing-portal:${getClientIp(request)}`, { limit: 10, windowMs: 60_000 });
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: "Too many requests — try again shortly." }, { status: 429 });
  }

  const customerId = await getStripeCustomerId(account.id);
  if (!customerId) {
    return NextResponse.json({ error: "No billing account yet — subscribe first." }, { status: 400 });
  }

  try {
    const origin = new URL(request.url).origin;
    const session = await stripe().billingPortal.sessions.create({
      customer: customerId,
      return_url: `${origin}/account`,
    });
    return NextResponse.json({ url: session.url });
  } catch (err) {
    logError("api/billing/portal", "failed to create portal session", err);
    return NextResponse.json({ error: "Couldn't open the billing portal." }, { status: 500 });
  }
}
