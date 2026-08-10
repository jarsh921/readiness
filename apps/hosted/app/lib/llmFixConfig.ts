import { DEFAULT_LLM_FIX_MODEL } from "@readiness/scanner";

// Shared between api/github/create-fix-pr/route.ts (the manual flow) and
// api/github/webhook/route.ts (the reply-triggered retry) — both spend
// against the same per-call policy, so it lives in one place rather than
// two constants that have to be kept in sync by hand.
export const LLM_FIX_COST_CEILING_USD = 0.5;

// Still real ANTHROPIC_API_KEY billing, never subscription auth — just a
// cheaper model outside production so iterating on the LLM-fix path locally
// (`next dev`) doesn't repeatedly spend Opus-tier tokens on the same
// handful of test findings. LLM_FIX_MODEL is an explicit escape hatch (e.g.
// to force Opus locally for a realistic test); absent that, Next.js sets
// NODE_ENV=production for any real build — including Vercel Preview — so
// this only ever selects the cheap model under `next dev`.
export function llmFixModel(): string {
  return process.env.LLM_FIX_MODEL ?? (process.env.NODE_ENV === "production" ? DEFAULT_LLM_FIX_MODEL : "claude-haiku-4-5");
}
