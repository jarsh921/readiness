import { createHmac, timingSafeEqual } from "node:crypto";

// Integrity-only, not encryption — the payload isn't secret, it just
// shouldn't be trivially forgeable by hand-editing the cookie value.
function sign(payload: string): string {
  const secret = process.env.COOKIE_SIGNING_SECRET;
  if (!secret) throw new Error("COOKIE_SIGNING_SECRET is not set");
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function serializeSigned(value: unknown): string {
  const payload = Buffer.from(JSON.stringify(value), "utf-8").toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/**
 * Any parse/verify failure (missing cookie, tampered value, wrong shape,
 * missing secret) returns undefined rather than throwing — every consumer
 * in this app treats a bad cookie as "not present," never a crash. `isValid`
 * is a type guard so callers get a properly-typed result back, not just
 * `unknown`.
 */
export function parseSigned<T>(rawCookieValue: string | undefined, isValid: (parsed: unknown) => parsed is T): T | undefined {
  if (!rawCookieValue) return undefined;

  const parts = rawCookieValue.split(".");
  if (parts.length !== 2) return undefined;
  const [payload, signature] = parts;

  let expectedSignature: string;
  try {
    expectedSignature = sign(payload);
  } catch {
    return undefined;
  }

  const signatureBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSignature);
  if (signatureBuf.length !== expectedBuf.length || !timingSafeEqual(signatureBuf, expectedBuf)) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8"));
    return isValid(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
