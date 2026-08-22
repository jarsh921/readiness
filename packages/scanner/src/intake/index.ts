import type { IntakeAnswers, PassiveSignals, RepoHandle } from "@readiness/core";
import { detectPassiveSignals } from "./passiveSignals.js";
import { collectIntakeAnswers } from "./questions.js";
import type { FetchedPage } from "../live/fetchPage.js";

export { deriveIntakeFindings } from "./deriveFindings.js";

export interface IntakeResult {
  intake: IntakeAnswers;
  passiveSignals: PassiveSignals;
}

/**
 * Passive-first: detect what we can from the repo/live target — framework,
 * Supabase/Firebase/Stripe/Sentry presence — without ever asking anything.
 * `collectIntakeAnswers` no longer prompts either (the interactive
 * questionnaire was removed — see questions.ts); it always returns the same
 * conservative defaults. `providedAnswers` still lets a caller that builds
 * an `IntakeAnswers` some other way (e.g. a web form's fixed defaults)
 * short-circuit straight past that call.
 */
export async function runIntake(input: {
  repo?: RepoHandle;
  live?: { baseUrl: string; fetchPage(path: string): Promise<FetchedPage> };
  yes: boolean;
  providedAnswers?: IntakeAnswers;
}): Promise<IntakeResult> {
  const passiveSignals = await detectPassiveSignals({ repo: input.repo, live: input.live });
  const intake = input.providedAnswers ?? (await collectIntakeAnswers(passiveSignals, { yes: input.yes }));
  return { intake, passiveSignals };
}
