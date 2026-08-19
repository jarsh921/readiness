import type { Check, CheckInput, Finding } from "@readiness/core";

const VALIDATION_SENSITIVE_TYPES = new Set(["email", "tel", "url", "number"]);

export const formValidationCheck: Check = {
  id: "functional.form-no-validation",
  domain: "functional",
  title: "form without client-side validation",
  description:
    "Passive DOM inspection only — forms are never submitted (submitting a form on someone's live app risks real side effects like signups, emails, or charges).",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const findings: Finding[] = [];

    for (const form of input.live.crawlResult.forms) {
      const unvalidatedSensitiveFields = form.fields.filter(
        (f) => VALIDATION_SENSITIVE_TYPES.has(f.type) && !f.hasRequired && !f.hasPattern,
      );

      if (!form.hasNoValidate && unvalidatedSensitiveFields.length === 0) continue;

      const reasons: string[] = [];
      if (form.hasNoValidate) reasons.push("the form has novalidate set, disabling browser validation entirely");
      if (unvalidatedSensitiveFields.length > 0) {
        reasons.push(
          `${unvalidatedSensitiveFields.length} field(s) of type ${[...new Set(unvalidatedSensitiveFields.map((f) => f.type))].join("/")} have no required or pattern attribute`,
        );
      }

      findings.push({
        id: `functional.form-no-validation:${form.pageUrl}:${form.selector}`,
        checkId: "functional.form-no-validation",
        domain: "functional",
        title: "form without client-side validation",
        detail: `Form on ${form.pageUrl} (${form.selector}): ${reasons.join("; ")}.`,
        severity: 4,
        confidence: 0.6,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Adds required/pattern attributes (or equivalent JS validation) to this form's fields.",
          fixAvailable: false,
          guidance: "This doesn't replace server-side validation — it just prevents obviously-bad input and gives users faster feedback.",
        },
        locator: { url: form.pageUrl, selector: form.selector },
      });
    }

    return findings;
  },
};
