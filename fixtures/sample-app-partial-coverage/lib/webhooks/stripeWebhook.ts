import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "", { apiVersion: "2024-06-20" });

// Seeded compound-risk fixture: this file is both sensitive (webhook path +
// stripe/constructEvent content markers) and flagged by
// reliability.external-call-no-timeout (the notifyReconciliationService call
// below has no timeout), and has 0% coverage in coverage/coverage-summary.json
// — the headline case coverage-report-analysis is meant to surface.
export async function handleStripeWebhook(rawBody: string, signature: string): Promise<void> {
  const event = stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET ?? "");

  if (event.type === "checkout.session.completed") {
    await notifyReconciliationService(event.id);
  }
}

async function notifyReconciliationService(eventId: string): Promise<void> {
  const response = await fetch("https://internal.example.com/reconcile", {
    method: "POST",
    body: JSON.stringify({ eventId }),
  });
  if (!response.ok) throw new Error("reconciliation notify failed");
}
