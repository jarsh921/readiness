import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * GitHub's webhook signing scheme — HMAC-SHA256 over the raw request body,
 * sent as `X-Hub-Signature-256: sha256=<hex>`. Same timing-safe-compare
 * posture as signedCookie.ts's sign/verify: different-length inputs are
 * rejected before the constant-time compare, since timingSafeEqual throws
 * on a length mismatch rather than returning false.
 */
export function verifyGithubWebhookSignature(rawBody: string, signatureHeader: string | null, secret: string | undefined): boolean {
  if (!secret || !signatureHeader) return false;
  if (!signatureHeader.startsWith("sha256=")) return false;

  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const signatureBuf = Buffer.from(signatureHeader);
  const expectedBuf = Buffer.from(expected);
  if (signatureBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(signatureBuf, expectedBuf);
}
