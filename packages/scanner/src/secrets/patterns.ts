export interface SecretMatch {
  type: string;
  /** conventional env var name to scaffold into .env.example for the green fix */
  envVarName: string;
  /** redacted: first 4 / last 4 chars only — never the full secret */
  redacted: string;
  confidence: number;
}

interface KnownPattern {
  type: string;
  envVarName: string;
  regex: RegExp;
  confidence: number;
  // Checked in a window around the matched value; if it matches, the value
  // is excluded entirely (not reported under this type OR the generic
  // fallback) — for values that are only sometimes safe to expose,
  // depending on surrounding context, unlike VALUE_PREFIX_ALLOWLIST's
  // values below (which are unconditionally safe by their prefix alone).
  contextAllowlist?: RegExp;
}

const KNOWN_PATTERNS: KnownPattern[] = [
  { type: "stripe_live_secret_key", envVarName: "STRIPE_SECRET_KEY", regex: /sk_live_[A-Za-z0-9]{10,}/g, confidence: 0.97 },
  // Deliberately NOT flagging pk_live_ (Stripe's publishable key): Stripe's
  // own docs say it's meant to be embedded in client-side code — it
  // identifies the account, it doesn't authorize anything on its own. Used
  // to be in this list; removed after finding it's a false-positive-by-design,
  // not just a low-confidence one (severity was hardcoded to 10 regardless
  // of confidence, so a "possible exposed secret" for something Stripe
  // requires you to expose was actively misleading).
  { type: "aws_access_key_id", envVarName: "AWS_ACCESS_KEY_ID", regex: /AKIA[0-9A-Z]{16}/g, confidence: 0.95 },
  {
    type: "google_api_key",
    envVarName: "GOOGLE_API_KEY",
    regex: /AIza[0-9A-Za-z\-_]{35}/g,
    confidence: 0.9,
    // An AIza-prefixed value inside a Firebase Web SDK config object
    // (recognizable by its sibling fields — authDomain/messagingSenderId
    // are essentially unique to Firebase, and firebaseapp.com/
    // firebasestorage.app are Firebase's own fixed domains) is Firebase's
    // "apiKey", not a general Google Cloud API key sharing the same AIza
    // format. Firebase's own docs are explicit this is meant to ship in
    // client code — the real security boundary is Firebase Security
    // Rules and Auth settings, not secrecy of this value. Different from
    // (and a stronger case than) a Google Maps Platform key, whose safety
    // depends on an HTTP referrer restriction actually being configured —
    // confirmed live against file-flow.up.railway.app: the Maps/Geocoding
    // API wasn't even enabled on the project (so the key can't be used for
    // that regardless), and Firebase's own signUp endpoint independently
    // rejected the request with ADMIN_ONLY_OPERATION, showing the site's
    // real access control is enforced by Firebase itself, not by hiding
    // this value.
    contextAllowlist: /authDomain|messagingSenderId|firebaseapp\.com|firebasestorage\.app|firebaseio\.com|firebaseConfig/i,
  },
  // Order matters: the more specific prefixes must be tried before the bare
  // "sk-" fallback excludes them via negative lookahead, so a single key
  // value only ever matches one pattern/type, never two.
  { type: "openai_project_api_key", envVarName: "OPENAI_API_KEY", regex: /sk-proj-[A-Za-z0-9_-]{20,}/g, confidence: 0.9 },
  { type: "anthropic_api_key", envVarName: "ANTHROPIC_API_KEY", regex: /sk-ant-[A-Za-z0-9_-]{20,}/g, confidence: 0.95 },
  { type: "openai_api_key", envVarName: "OPENAI_API_KEY", regex: /sk-(?!proj-|ant-)[A-Za-z0-9]{20,}/g, confidence: 0.75 },
];

// Text containing any of these should never trip the generic high-entropy
// fallback — build hashes, subresource-integrity hashes, inline image data,
// and Sentry SDK internals (release IDs, trace/config constants it bundles
// into the client) are extremely common and are not secrets.
//
// The csrf/xsrf/authenticity_token/requestverificationtoken keywords cover
// the major web frameworks' anti-forgery tokens, which are high-entropy,
// randomly-generated, AND intentionally shipped to the browser by design
// (their protection comes from being single-use/session-scoped and checked
// server-side, not from secrecy) — Django's csrfmiddlewaretoken, Rails' and
// Laravel's shared "csrf-token" meta-tag convention plus Rails'
// authenticity_token hidden field, Spring Security's _csrf, and ASP.NET's
// __RequestVerificationToken (belt-and-suspenders alongside the CfDJ prefix
// allowlist below, in case a future Data Protection payload format changes
// that fixed prefix). Deliberately narrow and CSRF-specific — a bare
// "token" or "_token" keyword is NOT included here, since fields named
// api_token/access_token/auth_token legitimately do carry real secrets and
// suppressing those would hide a real leak. Symfony's default CSRF field
// name is also just "_token" for the same reason and isn't covered by this
// list — a real gap, not an oversight, given that tradeoff.
//
// <meta ... content="..."> covers third-party site-ownership-verification
// tags: Google Search Console's google-site-verification, Bing's
// msvalidate.01, Facebook's facebook-domain-verification, Pinterest's
// p:domain_verify, Yandex's yandex-verification, and every other
// security/analytics/SEO vendor's variant of the same pattern. These are
// high-entropy, vendor-issued tokens placed directly in a public <meta>
// tag specifically so a third-party crawler can verify domain ownership —
// structurally public by construction (a <meta> tag can't be hidden from
// anyone who views source), not a leak. Matches on the tag shape itself
// rather than enumerating every vendor's specific meta name, since new
// vendor tags appear often enough that a name-by-name list would always be
// one step behind. Confirmed live against a real Next.js site
// (seoloupe.com) false-positiving on GridinSoft's "gridinsoft-key" tag.
//
// alphabet/charset: a custom short-code/ID-generation character set (e.g.
// `const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'` — deliberately
// excluding visually-confusable characters like 0/O/1/I) is high-entropy
// by the same coincidental-looking-random measure as a real secret, but is
// a public specification of allowed symbols, not something meant to be
// hidden — same reasoning as the base64-alphabet prefix already excluded
// below, just an arbitrary custom variant instead of the standard
// sequential one, so it has to be caught by nearby variable-name context
// instead of a fixed prefix. Confirmed live against a real site
// (babyphone.online) false-positiving on exactly this.
const ALLOWLIST_CONTEXT =
  /(data:image\/|\.map["'\s]|integrity=|sha256-|sha384-|sha512-|__next_f|_next\/static|sentry|csrf|xsrf|authenticity_token|requestverificationtoken|<meta[^>]*\bcontent\s*=|alphabet|charset)/i;

// Platform-issued resource IDs that are identifiers, not secrets: Vercel
// deployment/project/team IDs (dpl_/prj_/team_), and similarly-shaped IDs
// from other hosts. These are meant to be visible in client bundles.
//
// CfDJ is ASP.NET Core's Data Protection API payload signature — its
// protected-payload format has a fixed magic-header/key-ID prefix that base64
// always renders as "CfDJ", regardless of app or deployment. Anti-forgery
// (__RequestVerificationToken) hidden fields and cookies, and Blazor Server's
// serialized component-state descriptors, are ALL protected payloads
// intentionally shipped to the browser — their security comes from the
// server-side key ring, not from being hidden, so unlike a real API key they
// are not a secret just because they're high-entropy. Confirmed live against
// a real ASP.NET Core site (dipetrillolaw.com) that was false-positiving on
// exactly this.
//
// VP8 is libwebp's internal C-derived naming convention (VP8LColorIndex...,
// VP8LHuffman..., VP8GetInfo, etc.) — any JS/WASM port of the WebP codec
// bundles dozens of these as plain string identifiers, several long/mixed-
// case/digit-containing enough to trip the generic fallback on their own.
//
// The base64/base62 alphabet ("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop...")
// is the single most common "looks random but isn't" string in any bundle —
// it's the defining constant of virtually every hand-rolled base64 encoder/
// decoder shipped to the client, and by construction has maximum possible
// Shannon entropy for its alphabet (every character appears with equal
// frequency) despite being a fixed, sequential, non-random literal. Matching
// on its sequential A-Z-then-a-z prefix is safe — no real credential is
// shaped like the literal alphabet in order. Both confirmed live against a
// real Next.js site (falbor.xyz) that was false-positiving on exactly these
// two — a bundled WebP decoder and a bundled base64 implementation, not
// anything resembling an exposed credential.
//
// A leading "/" means the value is a URL path, not a credential — no real
// secret is ever formatted as a path (they're bare tokens/hashes, never
// slash-delimited segments). A path is public by construction regardless of
// how it got into the bundle: it's the literal address a fetch() call
// requests, visible to anyone via the Network tab whether or not it also
// happens to appear in the page/bundle source. Confirmed live against a
// real Next.js site (streamvista.xyz) false-positiving on
// "/api/sports/badges/<lz-string-compressed-query>" — a GET route with a
// compressed/serialized query segment baked into the path, not a secret.
// Supabase's modern API key system (2024+) splits what used to be one JWT
// "anon key" into two explicitly-named, differently-prefixed keys:
// sb_publishable_... is documented by Supabase itself as safe to embed in
// client-side/mobile code (its security boundary is Row-Level-Security
// policies on the database side, not secrecy of this key) — the direct
// analog of Stripe's pk_live_, excluded above for the same reason.
// sb_secret_... is the real secret and is deliberately NOT included here,
// so it still trips the generic fallback. Confirmed live: found hardcoded
// in a real Android app's Kotlin source (ataraxiagoddess/BudgetBrewer)
// where it was correctly being used exactly as Supabase's docs describe.
const VALUE_PREFIX_ALLOWLIST = /^(dpl_|prj_|team_|CfDJ|VP8|ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz|sb_publishable_|\/)/;

const GENERIC_MIN_LENGTH = 32;
const GENERIC_MIN_ENTROPY = 4.0;
const GENERIC_TOKEN = /["'`]([A-Za-z0-9+/_-]{32,})["'`]/g;

export function scanForSecrets(text: string): SecretMatch[] {
  const matches: SecretMatch[] = [];
  const seen = new Set<string>();
  // Values already classified by a KNOWN_PATTERNS entry — checked again in
  // the generic fallback below so the same value never produces two
  // findings (once as e.g. "google_api_key", once as
  // "generic_high_entropy_string"). Found live: trippymate.ai's Google
  // Maps/Places keys each triggered both, doubling the finding count for
  // no new information.
  const knownValues = new Set<string>();

  for (const pattern of KNOWN_PATTERNS) {
    pattern.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.regex.exec(text))) {
      const value = m[0];
      knownValues.add(value);

      if (pattern.contextAllowlist) {
        const context = text.slice(Math.max(0, m.index - 60), m.index + value.length + 150);
        if (pattern.contextAllowlist.test(context)) continue;
      }

      const key = `${pattern.type}:${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({
        type: pattern.type,
        envVarName: pattern.envVarName,
        redacted: redact(value),
        confidence: pattern.confidence,
      });
    }
  }

  GENERIC_TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = GENERIC_TOKEN.exec(text))) {
    const value = m[1];
    if (value.length < GENERIC_MIN_LENGTH) continue;
    if (VALUE_PREFIX_ALLOWLIST.test(value)) continue;
    if (knownValues.has(value)) continue;

    const context = text.slice(Math.max(0, m.index - 40), m.index + value.length + 40);
    if (ALLOWLIST_CONTEXT.test(context)) continue;

    // Real tokens (base64/hex/JWT-style secrets) virtually always mix in
    // digits. Minified JS is full of long, high-entropy-looking camelCase
    // identifiers (e.g. "getDeploymentIdQueryOrEmptyString") that are pure
    // alphabetic and would otherwise flood this with false positives.
    if (!/\d/.test(value)) continue;

    if (shannonEntropy(value) < GENERIC_MIN_ENTROPY) continue;

    const key = `generic_high_entropy:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);

    matches.push({
      type: "generic_high_entropy_string",
      envVarName: `SECRET_${matches.length + 1}`,
      redacted: redact(value),
      confidence: 0.4,
    });
  }

  return matches;
}

function redact(value: string): string {
  if (value.length <= 8) return "*".repeat(value.length);
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}
