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

-- The full ranked ScoredFinding[] for this scan — findings_summary above only
-- ever kept the top 5 (enough for a Check Run's text), which wasn't enough
-- once /report/[owner]/[repo] needed to render the complete list. Nullable:
-- rows written before this column existed won't have it, and the report page
-- treats that the same as "no report recorded yet" rather than erroring.
ALTER TABLE scans ADD COLUMN IF NOT EXISTS findings JSONB;

CREATE INDEX IF NOT EXISTS scans_owner_repo_created_idx
  ON scans (owner, repo, created_at);

-- One row per AI-fix decline that got posted as a question comment on a fix
-- PR (see api/github/webhook/route.ts's issue_comment handling). account_id
-- is what lets a reply-triggered retry — arriving async, with no session —
-- know whose quota to check and bill. finding_id is Finding's own stable
-- per-instance id (`${checkId}:${locatorHash}`), reused here rather than
-- inventing a new key. marker is a hidden token embedded in the posted
-- comment's body, kept as a first-try match but not relied on — GitHub's
-- "Quote reply" was found live to strip it, so it never actually survives a
-- normal reply. question_number (the "N" in the comment's visible "N of M")
-- is the primary, reliable match: a reply that opens with that number (see
-- lib/replyTags.ts) matches this row exactly regardless of reply order or
-- how many other questions are still open — it's stored per-row (not
-- recomputed from array position) so it stays correct as sibling questions
-- on the same PR get resolved out of order.
-- resolved_at is set (not the row deleted) once its checkbox is checked or
-- its question answered, so the dismiss checkbox's "uncheck to undo" path
-- can still look the row up by comment_id afterward — see
-- dismissCheckboxTransition (lib/dismissCheckbox.ts) and its handling in
-- webhook/route.ts. NULL means still open/unanswered.
CREATE TABLE IF NOT EXISTS pending_llm_fix_questions (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  finding_id TEXT NOT NULL,
  comment_id BIGINT NOT NULL,
  marker TEXT NOT NULL UNIQUE,
  question_number INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS pending_llm_fix_questions_pr_idx
  ON pending_llm_fix_questions (owner, repo, pr_number);

-- A finding a human reviewed and confirmed doesn't need action ("Confirmed —
-- no change needed" in PunchList.tsx). Previously this only lived in the
-- browser's localStorage (lib/history.ts) — real, but scoped to one scan's
-- result in one browser, so it never reached the webhook-triggered automatic
-- scan or the AI-fix flow, both of which would re-flag and re-ask about the
-- exact same finding on the very next push. This table is what those paths
-- (webhook/route.ts, lib/computeFixPR.ts, api/scan/route.ts) now check
-- before surfacing or fixing a finding for a GitHub-connected repo. Manual
-- dismissals only for now (v1) — not wired to an AI-fix decline, since
-- inferring "genuinely not applicable" vs. "still needs work" from the
-- model's free-text reason isn't reliable enough to auto-suppress on. Keyed
-- by owner/repo directly (not account_id), same reasoning as scans/
-- pending_llm_fix_questions — no real installation-to-account mapping yet.
-- finding_id is Finding's own id (checkId + a locator like file path, or
-- file+match-index for some checks — see each check's own id construction),
-- reused as-is rather than inventing a new key. No separate invalidation
-- logic on top: most checks key by something that only changes when the
-- underlying issue itself does (a package/version, a file path), so a
-- dismissal keeps applying to the same real-world finding across rescans;
-- a few checks key by a match's index within a file, where an unrelated
-- edit above it could in principle shift the index and the dismissal along
-- with it — an accepted rough edge, not a guarantee.
CREATE TABLE IF NOT EXISTS dismissed_findings (
  id BIGSERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner, repo, finding_id)
);

CREATE INDEX IF NOT EXISTS dismissed_findings_owner_repo_idx
  ON dismissed_findings (owner, repo);

-- A user-set deployed URL to crawl automatically on every webhook-triggered
-- scan (push and pull_request), so the "live" checks (accessibility,
-- broken links, form validation, security headers) — which today only ever
-- run on a manual scan where the URL is typed in per-submission — also run
-- unattended. Keyed by owner/repo directly, same reasoning as the other
-- webhook-scoped tables above. One row per repo (UNIQUE), not history —
-- there's only ever one "current" live URL for a repo, unlike scans.
CREATE TABLE IF NOT EXISTS repo_live_urls (
  id BIGSERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  live_url TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner, repo)
);

-- What attemptAutoFixPR (api/github/webhook/route.ts) does with a
-- webhook-triggered scan's findings: 'pr' (default, today's existing
-- behavior — open a fix PR, deterministic + AI fixes) or 'issue' (read-only
-- — file a plain issue describing the findings, no code changes, no LLM
-- spend at all). No row means 'pr', same "one current setting per repo"
-- shape as repo_live_urls above. Only read by the automated push-triggered
-- flow — the manual "Open PR with AI-generated fixes" dashboard button is a
-- distinct, explicit per-click action and ignores this setting entirely.
CREATE TABLE IF NOT EXISTS repo_fix_modes (
  id BIGSERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'pr' CHECK (mode IN ('pr', 'issue')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner, repo)
);

-- Idempotency guard for api/github/webhook/route.ts, keyed on GitHub's own
-- `X-GitHub-Delivery` header. Confirmed live via Vercel's runtime logs: a
-- single push produced two near-simultaneous POST /api/github/webhook
-- invocations (0.5s apart) even though GitHub's own delivery log recorded
-- only one delivery ID for it — cause unconfirmed (GitHub-side retry vs.
-- Vercel-side duplicate invocation), but the fix is the same either way.
-- Without this, that race let two concurrent calls both pass the
-- findOpenFixPullRequest "is one already open" check before either had
-- created one, opening two fix PRs from a single trigger. No cleanup job —
-- delivery IDs are one-time-use by nature and the table is tiny relative to
-- everything else here; revisit only if retention actually becomes a cost.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
