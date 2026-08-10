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

-- Phase 2/3: one row per webhook-triggered scan (PR opened/synchronized, or
-- a push to the default branch). owner/repo are stored directly rather than
-- joined through accounts — a webhook payload always carries them, and the
-- dashboard query (account.githubLogin = owner) is a reasonable stand-in for
-- a real installation-to-account mapping until org installations exist.
-- findings_summary is JSONB (not a normalized findings table) — this only
-- ever needs to be read back whole for a summary/trend view, never queried
-- by individual finding.
CREATE TABLE IF NOT EXISTS scans (
  id BIGSERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  readiness_score INTEGER NOT NULL,
  findings_summary JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS scans_owner_repo_created_idx
  ON scans (owner, repo, created_at);

-- One row per AI-fix decline that got posted as a question comment on a fix
-- PR (see api/github/webhook/route.ts's issue_comment handling). account_id
-- is what lets a reply-triggered retry — arriving async, with no session —
-- know whose quota to check and bill. finding_id is Finding's own stable
-- per-instance id (`${checkId}:${locatorHash}`), reused here rather than
-- inventing a new key. marker is the hidden token embedded in the posted
-- comment's body, used to match a reply back to this specific question via
-- GitHub's "Quote reply" (see the design note in the webhook route).
CREATE TABLE IF NOT EXISTS pending_llm_fix_questions (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  finding_id TEXT NOT NULL,
  comment_id BIGINT NOT NULL,
  marker TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pending_llm_fix_questions_pr_idx
  ON pending_llm_fix_questions (owner, repo, pr_number);
