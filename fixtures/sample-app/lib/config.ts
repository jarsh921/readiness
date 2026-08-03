// FAKE keys for scanner fixture — not real credentials, shaped only to
// match the exposed-secrets patterns for testing.
export const STRIPE_KEY = "sk_live_FAKE1234567890EXAMPLEKEYNOTREAL";

// Seeded issue: shaped like a real Anthropic API key, rendered client-side
// via ClientWidget below — should trip security.exposed-secrets via the
// anthropic_api_key pattern once shipped in a real production build.
export const ANTHROPIC_KEY = "sk-ant-api03-FAKE1234567890EXAMPLEKEYNOTREAL0000";
