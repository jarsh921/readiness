import * as clack from "@clack/prompts";
import type { IntakeAnswers, PassiveSignals } from "@readiness/core";

/**
 * Conservative defaults used when --yes skips interactive prompts. These
 * intentionally bias toward "ask/flag more," not less: a suppressed finding
 * is a missed critical issue, an extra flagged item is a one-click dismiss.
 */
const CONSERVATIVE_DEFAULTS: IntakeAnswers = {
  usage: "public",
  monthOneScale: "unknown",
  sensitiveData: "unknown",
  uptimeMonitoringConfigured: false,
  source: "default-conservative",
};

export async function collectIntakeAnswers(
  passiveSignals: PassiveSignals,
  opts: { yes: boolean },
): Promise<IntakeAnswers> {
  if (opts.yes) {
    return { ...CONSERVATIVE_DEFAULTS };
  }

  clack.intro("Production readiness intake — a few quick questions");

  const description = await clack.text({
    message: "What does this app let someone do, in one sentence?",
    placeholder: "e.g. lets users track expenses and split bills with friends",
  });
  if (clack.isCancel(description)) return cancelToDefaults();

  const usage = await clack.select({
    message: "Will strangers on the internet use this, or just you/your team?",
    options: [
      { value: "public", label: "Strangers / the general public" },
      { value: "private", label: "Just me or my team" },
    ],
  });
  if (clack.isCancel(usage)) return cancelToDefaults();

  const monthOneScale = await clack.select({
    message: "Roughly how many people do you expect to use it in month one?",
    options: [
      { value: "<100", label: "Under 100" },
      { value: "hundreds", label: "Hundreds" },
      { value: "thousands+", label: "Thousands or more" },
    ],
  });
  if (clack.isCancel(monthOneScale)) return cancelToDefaults();

  const sensitiveData = await clack.confirm({
    message: "Any health, financial, government-ID, or children's data involved?",
    initialValue: false,
  });
  if (clack.isCancel(sensitiveData)) return cancelToDefaults();

  const uptimeMonitoringConfigured = await clack.confirm({
    message: "Do you have uptime monitoring set up (e.g. a service that alerts you if the app goes down)?",
    initialValue: false,
  });
  if (clack.isCancel(uptimeMonitoringConfigured)) return cancelToDefaults();

  clack.outro("Thanks — running the scan now.");

  return {
    description: description || undefined,
    usage: usage as IntakeAnswers["usage"],
    monthOneScale: monthOneScale as IntakeAnswers["monthOneScale"],
    sensitiveData,
    uptimeMonitoringConfigured,
    source: "interactive",
  };
}

function cancelToDefaults(): IntakeAnswers {
  clack.cancel("Skipping remaining questions, using conservative defaults.");
  return { ...CONSERVATIVE_DEFAULTS };
}
