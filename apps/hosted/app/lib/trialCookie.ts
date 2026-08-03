import { createHmac, timingSafeEqual } from "node:crypto";

export interface TrialState {
  count: number;
  firstSeen: number;
}

export const FREE_RUN_LIMIT = 3;
export const TRIAL_COOKIE_NAME = "readiness.agentTestTrial";

// Integrity-only, not encryption — the count isn't secret, it just
// shouldn't be trivially incrementable by hand-editing the cookie value.
function sign(payload: string): string {
  const secret = process.env.COOKIE_SIGNING_SECRET;
  if (!secret) throw new Error("COOKIE_SIGNING_SECRET is not set");
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function serializeSigned(state: TrialState): string {
  const payload = Buffer.from(JSON.stringify(state), "utf-8").toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** Any parse/verify failure (missing cookie, tampered value, missing secret) returns {count: 0, ...} rather than throwing — a bad cookie should never crash the request, just reset the trial count. */
export function parseTrialState(rawCookieValue?: string): TrialState {
  const empty: TrialState = { count: 0, firstSeen: Date.now() };
  if (!rawCookieValue) return empty;

  const parts = rawCookieValue.split(".");
  if (parts.length !== 2) return empty;
  const [payload, signature] = parts;

  let expectedSignature: string;
  try {
    expectedSignature = sign(payload);
  } catch {
    return empty;
  }

  const signatureBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSignature);
  if (signatureBuf.length !== expectedBuf.length || !timingSafeEqual(signatureBuf, expectedBuf)) {
    return empty;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8"));
    if (typeof parsed.count !== "number" || typeof parsed.firstSeen !== "number") return empty;
    return { count: parsed.count, firstSeen: parsed.firstSeen };
  } catch {
    return empty;
  }
}

export function remainingRuns(state: TrialState): number {
  return Math.max(0, FREE_RUN_LIMIT - state.count);
}
