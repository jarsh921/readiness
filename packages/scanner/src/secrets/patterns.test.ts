import { describe, it, expect } from "vitest";
import { scanForSecrets } from "./patterns.js";

describe("scanForSecrets — pre-existing patterns (regression)", () => {
  it("matches a Stripe live secret key", () => {
    const matches = scanForSecrets(`const key = "sk_live_${"a".repeat(20)}";`);
    expect(matches.some((m) => m.type === "stripe_live_secret_key")).toBe(true);
  });

  it("does not flag a Stripe live PUBLISHABLE key — Stripe's own docs say it belongs in client-side code, it isn't a secret", () => {
    const matches = scanForSecrets(`const stripe = Stripe("pk_live_${"a1B2".repeat(6)}");`);
    expect(matches.some((m) => m.type === "stripe_live_publishable_key")).toBe(false);
  });

  it("does not flag a Supabase PUBLISHABLE key — Supabase's own docs say it's safe for client-side/mobile code, RLS is the real security boundary — regression found live in a real Android app's Kotlin source", () => {
    const matches = scanForSecrets(`const val KEY = "sb_publishable_6DcNK-3AnsDadX2F2HoMDg_VwpbCHI0"`);
    expect(matches).toEqual([]);
  });

  it("still flags a Supabase SECRET key — only the publishable prefix is excluded", () => {
    const matches = scanForSecrets(`const val KEY = "sb_secret_aB3xQ9mK2pL7vN4wR8tY1uI6oP5sD0fG"`);
    expect(matches.length).toBeGreaterThan(0);
  });

  it("matches an AWS access key id", () => {
    const matches = scanForSecrets(`AKIA${"A".repeat(16)}`);
    expect(matches.some((m) => m.type === "aws_access_key_id")).toBe(true);
  });

  it("matches a Google API key", () => {
    const matches = scanForSecrets(`AIza${"A".repeat(35)}`);
    expect(matches.some((m) => m.type === "google_api_key")).toBe(true);
  });

  it("does not also flag a known-pattern value (e.g. google_api_key) as a second, duplicate generic_high_entropy_string finding — regression found live against trippymate.ai, where every Google Maps key was reported twice", () => {
    const value = "AIzaa1jYFrm5B4ZnwunGn3LYEe2bLtCWC3p2n0o";
    const matches = scanForSecrets(`const key: string = "${value}";`);
    expect(matches.filter((m) => m.redacted === "AIza...2n0o")).toHaveLength(1);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("does not flag a Firebase Web SDK apiKey (identified by its sibling authDomain/messagingSenderId fields) — Firebase's own docs say this is meant to ship in client code, the real security boundary is Security Rules/Auth settings, not secrecy — regression found live against file-flow.up.railway.app", () => {
    const matches = scanForSecrets(`
      const firebaseConfig = {
        apiKey: "AIzafRoZh3op7RLYkEBWMpZb0CmiWMvCUdQWjRc",
        authDomain: "file-flow-bc351.firebaseapp.com",
        projectId: "file-flow-bc351",
        storageBucket: "file-flow-bc351.firebasestorage.app",
        messagingSenderId: "604758452946",
        appId: "1:604758452946:web:9a9ae93ffe261e57af5b0b",
      };
    `);
    expect(matches).toEqual([]);
  });

  it("still flags a bare AIza-shaped value with no Firebase config context (e.g. an unrestricted Google Maps Platform key) — regression: the Firebase allowlist above must not swallow every google_api_key match", () => {
    const matches = scanForSecrets(`const key = "AIzaa1jYFrm5B4ZnwunGn3LYEe2bLtCWC3p2n0o";`);
    expect(matches.some((m) => m.type === "google_api_key")).toBe(true);
  });
});

describe("scanForSecrets — AI-provider keys", () => {
  it("matches an OpenAI project key as openai_project_api_key only", () => {
    const value = `sk-proj-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const types = matches.filter((m) => m.redacted.startsWith("sk-p")).map((m) => m.type);
    expect(types).toEqual(["openai_project_api_key"]);
  });

  it("matches an Anthropic key as anthropic_api_key only", () => {
    const value = `sk-ant-api03-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const types = matches.filter((m) => m.redacted.startsWith("sk-a")).map((m) => m.type);
    expect(types).toEqual(["anthropic_api_key"]);
  });

  it("matches a bare OpenAI key (no proj-/ant- prefix) as openai_api_key only", () => {
    const value = `sk-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const types = matches.filter((m) => m.redacted.startsWith("sk-")).map((m) => m.type);
    expect(types).toEqual(["openai_api_key"]);
  });

  it("does not double-count a single key value under two of the three AI-provider types", () => {
    const value = `sk-ant-api03-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    const aiProviderTypes = new Set(["openai_project_api_key", "anthropic_api_key", "openai_api_key"]);
    const matchingTypes = matches.filter((m) => aiProviderTypes.has(m.type));
    expect(matchingTypes).toHaveLength(1);
  });

  it("does not match Google's existing google_api_key pattern for an OpenAI/Anthropic key (no duplicate coverage)", () => {
    const value = `sk-ant-api03-${"A1b2".repeat(10)}`;
    const matches = scanForSecrets(`const key = "${value}";`);
    expect(matches.some((m) => m.type === "google_api_key")).toBe(false);
  });
});

describe("scanForSecrets — generic high-entropy fallback", () => {
  it("flags a long, high-entropy quoted string with no known-provider shape", () => {
    const value = "aB3xQ9mK2pL7vN4wR8tY1uI6oP5sD0fG";
    const matches = scanForSecrets(`const token = "${value}";`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(true);
  });

  it("does not flag an ASP.NET Core Data Protection payload (CfDJ-prefixed) — regression for a real false positive found live against an ASP.NET Core site", () => {
    // A real (redacted-shape) __RequestVerificationToken value: CfDJ-prefixed,
    // long, high-entropy, contains digits — would trip the generic fallback
    // without the prefix allowlist.
    const token =
      "CfDJ8P7xkRH6h6pHn5jGjUkF3EEJ0CkVbgnLnbMack81H0AfAkiNG5YjGA8qBDmzq31V8VYvpqe2i3lcB85sTwImhCRha9mhDd5RLE9_PURp9duyemlq3WlKKCOh8smUYEW-jEf5cbsEwUp1MCNRgYrzBH8";
    const matches = scanForSecrets(`<input type="hidden" name="__RequestVerificationToken" value="${token}" />`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("does not flag a custom ID/short-code character-set constant — regression for a real false positive found live against babyphone.online", () => {
    const matches = scanForSecrets(`const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // zonder 0/O/1/I`);
    expect(matches).toEqual([]);
  });

  const csrfValue = "aB3xQ9mK2pL7vN4wR8tY1uI6oP5sD0fGhJ7kL2mN9pQ4rS8tU1vW3xY6zA";

  it("does not flag Django's csrfmiddlewaretoken hidden field", () => {
    const matches = scanForSecrets(`<input type="hidden" name="csrfmiddlewaretoken" value="${csrfValue}">`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("does not flag Rails' authenticity_token hidden field", () => {
    const matches = scanForSecrets(`<input type="hidden" name="authenticity_token" value="${csrfValue}" />`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("does not flag the shared Rails/Laravel csrf-token meta tag convention", () => {
    const matches = scanForSecrets(`<meta name="csrf-token" content="${csrfValue}">`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("does not flag Spring Security's _csrf hidden field", () => {
    const matches = scanForSecrets(`<input type="hidden" name="_csrf" value="${csrfValue}" />`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("still flags a real-looking secret next to an unrelated 'token' field name — the CSRF allowlist is intentionally narrow, not a blanket 'token' suppressor", () => {
    const matches = scanForSecrets(`<input type="hidden" name="api_token" value="${csrfValue}" />`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(true);
  });

  it("does not flag a bundled WebP codec's internal identifier — regression for a real false positive found live against falbor.xyz", () => {
    const matches = scanForSecrets(`X("VP8LColorIndexInverseTransformAlpha","MapAlpha","8b",function(t){return t})`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("does not flag a bundled base64 encoder/decoder's alphabet constant — regression for a real false positive found live against falbor.xyz", () => {
    const matches = scanForSecrets(
      `var o="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",f=0;`,
    );
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("does not flag a third-party site-ownership-verification meta tag — regression for a real false positive found live against seoloupe.com", () => {
    const matches = scanForSecrets(
      `<meta name="gridinsoft-key" content="s1nqo34n6sommzwwyowq99wllo7nnc1hu6cjjjzovlhg09zrp0h3bhixayvmyuk5" />`,
    );
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("still flags a real-looking secret that happens to also contain the literal substring 'content=' elsewhere in an unrelated line", () => {
    const matches = scanForSecrets(`const config = { content: "unrelated" };\nconst apiKey = "${csrfValue}";`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(true);
  });

  it("does not flag a URL path with a compressed/encoded query segment — regression for a real false positive found live against streamvista.xyz", () => {
    const matches = scanForSecrets(
      `fetch("/api/sports/badges/GwZg7AZpYEZgHCAjAJgCzrAThFlBWSUYAUwVmDW2nmAmD32FrWGHXbeAENgBjUgg5sSdTt0z1Rvdqyw8xAkpjJ8wAE3IpIIbiAgh1IPvsO4zMECgIUmfFFzBl4ReaIdNaYJ2NEQgA")`,
    );
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(false);
  });

  it("still flags a real-looking secret that doesn't start with a leading slash", () => {
    const matches = scanForSecrets(`const apiKey = "${csrfValue}";`);
    expect(matches.some((m) => m.type === "generic_high_entropy_string")).toBe(true);
  });
});
