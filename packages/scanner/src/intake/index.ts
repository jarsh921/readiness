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
 * Passive-first: detect what we can from the repo/live target before asking
 * anything. Only the questions in collectIntakeAnswers require the user —
 * everything else (framework, Supabase/Firebase/Stripe/Sentry presence) is
 * inferred without a prompt.
 */
export async function runIntake(input: {
  repo?: RepoHandle;
  live?: { fetchPage(path: string): Promise<FetchedPage> };
  yes: boolean;
}): Promise<IntakeResult> {
  const passiveSignals = await detectPassiveSignals({ repo: input.repo, live: input.live });
  const intake = await collectIntakeAnswers(passiveSignals, { yes: input.yes });
  return { intake, passiveSignals };
}
