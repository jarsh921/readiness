import type { IntakeAnswers, PassiveSignals } from "@readiness/core";

/**
 * Always used now — the interactive questionnaire this used to fall back
 * from has been removed (almost nobody filled it out, and the one field
 * that drove any behavior, uptimeMonitoringConfigured, now always produces
 * the same finding regardless of the answer — see deriveFindings.ts). These
 * intentionally bias toward "ask/flag more," not less, matching the
 * conservative-default philosophy the interactive flow used to have too.
 */
const CONSERVATIVE_DEFAULTS: IntakeAnswers = {
  usage: "public",
  monthOneScale: "unknown",
  sensitiveData: "unknown",
  uptimeMonitoringConfigured: false,
  source: "default-conservative",
};

// `passiveSignals`/`opts` are unused now that this never prompts, but kept
// in the signature so runIntake() (and every caller through it) needs no
// change if/when a passively-derived intake answer is ever worth adding.
export async function collectIntakeAnswers(_passiveSignals: PassiveSignals, _opts: { yes: boolean }): Promise<IntakeAnswers> {
  return { ...CONSERVATIVE_DEFAULTS };
}
