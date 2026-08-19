/**
 * Shared across every fix target (Next.js's next.config.js, Netlify's
 * _headers, Vercel's vercel.json) — one place to tune values so all three
 * stay in sync. Deliberately its own leaf module with no other imports:
 * addSecurityHeaders.ts, addNetlifyHeaders.ts, and addVercelHeaders.ts all
 * import from here, and addSecurityHeaders.ts also imports from the other
 * two (to orchestrate trying each platform in turn) — if this constant
 * lived in addSecurityHeaders.ts itself, that would be a circular import
 * evaluated eagerly at module-load time, which throws (the importing
 * module's top-level code runs before the const declaration further down
 * the file it's circularly importing back from).
 *
 * CSP's 'unsafe-inline' and HSTS's preload flag are deliberately
 * permissive/aggressive defaults; a real app may want to tighten these
 * once it has a working baseline, but a working baseline beats none.
 */
export const SECURITY_HEADER_ENTRIES: ReadonlyArray<{ key: string; value: string }> = [
  { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];
