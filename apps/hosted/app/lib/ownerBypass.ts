import { timingSafeEqual } from "node:crypto";

export const OWNER_BYPASS_HEADER = "x-owner-bypass-key";

/**
 * Constant-time comparison — this gates unlimited free LLM-calling runs, so
 * a timing side-channel that helps guess the secret matters here in a way it
 * wouldn't for a normal string check. Different-length inputs are rejected
 * before the timing-safe compare, since timingSafeEqual throws on a length
 * mismatch rather than returning false.
 */
export function hasValidBypassKey(providedHeader: string | null, expectedSecret: string | undefined): boolean {
  if (!expectedSecret) return false;
  if (!providedHeader || providedHeader.length !== expectedSecret.length) return false;
  return timingSafeEqual(Buffer.from(providedHeader), Buffer.from(expectedSecret));
}
