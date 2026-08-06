// In-memory, per-warm-instance sliding-window limiter. Not a real
// distributed rate limiter — a cold start or a request landing on a
// different warm serverless instance gets its own fresh window — but it
// needs no new infrastructure (KV/Redis, a new env var, a paid add-on) and
// meaningfully raises the bar over "unlimited," which is what existed
// before. IP-keyed specifically so it survives the trivial cookie-clearing
// bypass the trial-cookie limiter (trialCookie.ts) is exposed to.

interface Bucket {
  count: number;
  windowStart: number;
}

const buckets = new Map<string, Bucket>();

// Forget old buckets once the map grows large so a long-lived warm instance
// doesn't accumulate one entry per visitor forever.
const MAX_TRACKED_KEYS = 5000;

export function checkRateLimit(key: string, opts: { limit: number; windowMs: number }): { allowed: boolean } {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || now - existing.windowStart >= opts.windowMs) {
    buckets.set(key, { count: 1, windowStart: now });
    if (buckets.size > MAX_TRACKED_KEYS) evictOldest();
    return { allowed: true };
  }

  if (existing.count >= opts.limit) {
    return { allowed: false };
  }

  existing.count += 1;
  return { allowed: true };
}

function evictOldest(): void {
  let oldestKey: string | undefined;
  let oldestStart = Infinity;
  for (const [key, bucket] of buckets) {
    if (bucket.windowStart < oldestStart) {
      oldestStart = bucket.windowStart;
      oldestKey = key;
    }
  }
  if (oldestKey) buckets.delete(oldestKey);
}

/** Vercel sets x-forwarded-for on every request; the first hop is the real client. Falls back to a constant so local dev (no header) still works — just shares one bucket across all local requests. */
export function getClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) return forwardedFor.split(",")[0].trim();
  return "unknown";
}
