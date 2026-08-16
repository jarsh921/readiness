import { describe, expect, it } from "vitest";
import { collectIntakeAnswers } from "./questions.js";

describe("collectIntakeAnswers", () => {
  it("always returns conservative defaults — the interactive questionnaire was removed, never prompts", async () => {
    const answers = await collectIntakeAnswers({ detectedEcosystems: [] }, { yes: false });
    expect(answers).toEqual({
      usage: "public",
      monthOneScale: "unknown",
      sensitiveData: "unknown",
      uptimeMonitoringConfigured: false,
      source: "default-conservative",
    });
  });

  it("returns the same defaults regardless of opts.yes", async () => {
    const withYes = await collectIntakeAnswers({ detectedEcosystems: [] }, { yes: true });
    const withoutYes = await collectIntakeAnswers({ detectedEcosystems: [] }, { yes: false });
    expect(withYes).toEqual(withoutYes);
  });
});
