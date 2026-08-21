import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, getSessionAccount } from "../../../lib/accounts";
import { stripe, TIER_PRICE_ENV_VARS } from "../../../lib/stripe";
import { logError, logWarn } from "../../../lib/log";
import { checkRateLimit, getClientIp } from "../../../lib/rateLimit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const account = await getSessionAccount(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  if (!account) {
    return NextResponse.json({ error: "Sign in by connecting a GitHub repo first." }, { status: 401 });
  }

  // Each call creates a real Stripe Checkout Session — bound how fast a
  // single signed-in account can mint these.
  const rateLimit = checkRateLimit(`billing-checkout:${getClientIp(request)}`, { limit: 10, windowMs: 60_000 });
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: "Too many requests — try again shortly." }, { status: 429 });
  }

  let body: { tier?: unknown };
  try {
    body = await request.json();
  } catch (err) {
    logWarn("api/billing/checkout", "invalid request body", err);
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const tier = body.tier === "pro" || body.tier === "team" ? body.tier : undefined;
  if (!tier) {
    return NextResponse.json({ error: 'tier must be "pro" or "team".' }, { status: 400 });
  }

  const priceId = process.env[TIER_PRICE_ENV_VARS[tier]];
  if (!priceId) {
    return NextResponse.json({ error: "Billing isn't configured on this deployment." }, { status: 503 });
  }

  try {
    const origin = new URL(request.url).origin;
    const session = await stripe().checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      // client_reference_id survives on the Checkout Session itself;
      // subscription_data.metadata copies onto the Subscription object
      // Stripe creates, so every later customer.subscription.* webhook
      // event carries the account id directly without a DB lookup back
      // through stripe_customer_id.
      client_reference_id: String(account.id),
      subscription_data: { metadata: { accountId: String(account.id) } },
      success_url: `${origin}/account?checkout=success`,
      cancel_url: `${origin}/account?checkout=canceled`,
    });
    if (!session.url) return NextResponse.json({ error: "Couldn't start checkout." }, { status: 500 });
    return NextResponse.json({ url: session.url });
  } catch (err) {
    logError("api/billing/checkout", "failed to create checkout session", err);
    return NextResponse.json({ error: "Couldn't start checkout." }, { status: 500 });
  }
}
