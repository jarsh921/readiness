-- Phase 1 accounts/billing schema. Run once against the Neon database this
-- app is connected to (see apps/hosted/app/lib/db.ts) — no migration
-- framework: three tables doesn't justify one yet, revisit if the schema
-- grows past this.

CREATE TABLE IF NOT EXISTS accounts (
  id BIGSERIAL PRIMARY KEY,
  github_user_id BIGINT NOT NULL UNIQUE,
  github_login TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per account; a missing row (or tier='free') means the free tier.
-- Nullable Stripe columns: an account can exist (signed in) before ever
-- starting a checkout.
CREATE TABLE IF NOT EXISTS subscriptions (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL UNIQUE REFERENCES accounts(id),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  tier TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'pro', 'team')),
  status TEXT NOT NULL DEFAULT 'active',
  current_period_start TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A real ledger, not just a counter — one row per billable action. Cheap to
-- COUNT within a billing period for the entitlement check, and it's what a
-- later usage/score-history dashboard would read from directly, so this
-- doesn't need to change shape when that phase happens.
CREATE TABLE IF NOT EXISTS usage_events (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('llm_fix', 'agent_test')),
  cost_usd NUMERIC(10, 4) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS usage_events_account_kind_created_idx
  ON usage_events (account_id, kind, created_at);
