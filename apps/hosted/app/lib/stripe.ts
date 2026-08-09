import Stripe from "stripe";

let cached: Stripe | undefined;

export function stripe(): Stripe {
  if (!cached) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
    cached = new Stripe(key);
  }
  return cached;
}

export const TIER_PRICE_ENV_VARS = {
  pro: "STRIPE_PRICE_ID_PRO",
  team: "STRIPE_PRICE_ID_TEAM",
} as const;
