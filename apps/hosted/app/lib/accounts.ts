import { serializeSigned, parseSigned } from "./signedCookie";
import { sql } from "./db";

export const SESSION_COOKIE_NAME = "readiness.session";

export interface SessionState {
  accountId: number;
  issuedAt: number;
}

function isSessionState(value: unknown): value is SessionState {
  return typeof value === "object" && value !== null && typeof (value as SessionState).accountId === "number" && typeof (value as SessionState).issuedAt === "number";
}

export function serializeSession(state: SessionState): string {
  return serializeSigned(state);
}

export function parseSession(rawCookieValue: string | undefined): SessionState | undefined {
  return parseSigned(rawCookieValue, isSessionState);
}

export interface Account {
  id: number;
  githubUserId: number;
  githubLogin: string;
}

/**
 * Upsert on githubUserId — same account across every sign-in, and keeps
 * githubLogin in sync if the person renames their GitHub account. Called
 * from api/github/callback/route.ts right after the existing ownership
 * verification succeeds; connecting a repo *is* signing in in this app,
 * there's no separate login flow.
 */
// BIGSERIAL/BIGINT columns come back from the Neon driver as strings, not
// numbers (avoids silent precision loss for values beyond Number's safe
// integer range) — found live: SessionState.accountId ended up a string at
// runtime despite being typed number, which made isSessionState's own
// typeof check reject every real session cookie right after it was set.
// Account ids are nowhere near unsafe-integer territory, so Number(...) here
// is safe; convert at the DB boundary so every caller can trust `number`.
interface AccountRow {
  id: string;
  github_user_id: string;
  github_login: string;
}

function toAccount(row: AccountRow): Account {
  return { id: Number(row.id), githubUserId: Number(row.github_user_id), githubLogin: row.github_login };
}

export async function getOrCreateAccount(githubUserId: number, githubLogin: string): Promise<Account> {
  const rows = (await sql()(
    `INSERT INTO accounts (github_user_id, github_login)
     VALUES ($1, $2)
     ON CONFLICT (github_user_id) DO UPDATE SET github_login = excluded.github_login
     RETURNING id, github_user_id, github_login`,
    [githubUserId, githubLogin],
  )) as AccountRow[];
  return toAccount(rows[0]);
}

export async function getAccount(accountId: number): Promise<Account | undefined> {
  const rows = (await sql()(`SELECT id, github_user_id, github_login FROM accounts WHERE id = $1`, [accountId])) as AccountRow[];
  return rows[0] ? toAccount(rows[0]) : undefined;
}

/**
 * The stand-in for a real installation-to-account mapping described in
 * schema.sql's comment on the `scans` table: a webhook payload only ever
 * carries `owner`/`repo`, never our internal account id, so push/PR events
 * resolve the account by matching `owner` against the login the account
 * signed in with. Case-insensitive — GitHub logins are case-insensitive too.
 */
export async function getAccountByGithubLogin(githubLogin: string): Promise<Account | undefined> {
  const rows = (await sql()(`SELECT id, github_user_id, github_login FROM accounts WHERE lower(github_login) = lower($1)`, [
    githubLogin,
  ])) as AccountRow[];
  return rows[0] ? toAccount(rows[0]) : undefined;
}

/**
 * Reads and validates the session cookie, then loads the real account row —
 * every paid-feature route, billing route, and server-rendered page's
 * single entry point for "who is this." Returns undefined for any failure
 * (no cookie, tampered, deleted account), never throws. Takes the raw
 * cookie value rather than a NextRequest — same convention as
 * parseGithubInstall/isValidPendingInstallCookie — so it works identically
 * from a route handler (request.cookies.get(...)?.value) and a Server
 * Component (cookies() from next/headers).
 */
export async function getSessionAccount(rawCookieValue: string | undefined): Promise<Account | undefined> {
  const session = parseSession(rawCookieValue);
  if (!session) return undefined;
  return getAccount(session.accountId);
}
