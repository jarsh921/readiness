import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { stripe, TIER_PRICE_ENV_VARS } from "../../../lib/stripe";
import { upsertSubscription, markSubscriptionCanceled, type Tier } from "../../../lib/entitlements";
import { logError, logWarn } from "../../../lib/log";

export const runtime = "nodejs";

function tierFromPriceId(priceId: string): Tier | undefined {
  for (const [tier, envVar] of Object.entries(TIER_PRICE_ENV_VARS) as Array<[Tier, string]>) {
    if (process.env[envVar] === priceId) return tier;
  }
  return undefined;
}

/**
 * Shared by checkout.session.completed (which only carries a subscription
 * id, not the full object) and customer.subscription.updated (which carries
 * the full object directly) — both end up writing the same row shape.
 */
async function syncSubscriptionToDb(subscription: Stripe.Subscription): Promise<void> {
  const accountIdRaw = subscription.metadata.accountId;
  const accountId = accountIdRaw ? Number(accountIdRaw) : NaN;
  if (!Number.isFinite(accountId)) {
    logWarn("api/billing/webhook", "subscription has no accountId in metadata, skipping", subscription.id);
    return;
  }

  // current_period_start/end moved from the Subscription object itself onto
  // each SubscriptionItem as of a newer Stripe API version — found live via
  // a real TS compile error after upgrading the stripe package to pick up
  // Managed Payments support. One item per subscription here (this app only
  // ever creates single-price Checkout sessions), so the first item's
  // period is the subscription's period.
  const item = subscription.items.data[0];
  const priceId = item?.price.id;
  const tier = priceId ? tierFromPriceId(priceId) : undefined;
  if (!tier || !item) {
    logWarn("api/billing/webhook", `subscription price ${priceId} doesn't map to a known tier, skipping`, subscription.id);
    return;
  }

  const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;

  await upsertSubscription(accountId, {
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscription.id,
    tier,
    status: subscription.status,
    currentPeriodStart: new Date(item.current_period_start * 1000),
    currentPeriodEnd: new Date(item.current_period_end * 1000),
  });
}

export async function POST(request: NextRequest) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    logWarn("api/billing/webhook", "STRIPE_WEBHOOK_SECRET not configured");
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "missing signature" }, { status: 400 });
  }

  // Must be the raw, untouched body — Stripe's signature covers the exact
  // bytes it sent. request.json() would parse-and-reserialize, which can
  // legitimately produce different bytes (key order, whitespace) and break
  // verification.
  const rawBody = await request.text();

  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    logWarn("api/billing/webhook", "signature verification failed", err);
    return NextResponse.json({ error: "invalid signature" }, { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === "subscription" && typeof session.subscription === "string") {
          const subscription = await stripe().subscriptions.retrieve(session.subscription);
          await syncSubscriptionToDb(subscription);
        }
        break;
      }
      case "customer.subscription.updated": {
        await syncSubscriptionToDb(event.data.object as Stripe.Subscription);
        break;
      }
      case "customer.subscription.deleted": {
        const subscription = event.data.object as Stripe.Subscription;
        await markSubscriptionCanceled(subscription.id);
        break;
      }
      case "invoice.payment_failed": {
        // Stripe's own retry schedule, followed by a later
        // customer.subscription.updated (status -> past_due, then canceled
        // once retries exhaust), is what actually changes entitlement —
        // this event alone doesn't need to mutate anything, just logged
        // for visibility.
        logWarn("api/billing/webhook", "invoice payment failed", (event.data.object as Stripe.Invoice).id);
        break;
      }
      default:
        break;
    }
  } catch (err) {
    logError("api/billing/webhook", `failed handling ${event.type}`, err);
    return NextResponse.json({ error: "handler failed" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
