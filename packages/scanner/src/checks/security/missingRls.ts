import type { Check, CheckInput, Finding } from "@readiness/core";

const HEURISTIC_CONFIDENCE = 0.35;

export const missingRlsCheck: Check = {
  id: "security.missing-rls",
  domain: "security",
  title: "Possible missing row-level security / access rules",
  description:
    "Heuristic only: flags when a Supabase/Firebase client is used but no local policy/rules files were found. Verify manually — this cannot see policies configured directly in a provider dashboard.",
  requires: ["repo"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];

    const findings: Finding[] = [];

    if (input.ctx.passiveSignals.hasSupabaseClient) {
      const policyFiles = await input.repo.glob(["supabase/migrations/**/*.sql", "supabase/**/*.sql"]);
      if (policyFiles.length === 0) {
        findings.push({
          id: "security.missing-rls:supabase",
          checkId: "security.missing-rls",
          domain: "security",
          title: "Supabase client used, no local RLS policy files found",
          detail:
            "A Supabase client is initialized in this repo, but no SQL migration/policy files were found under supabase/. This may mean row-level security is unconfigured — or it may just be configured directly in the Supabase dashboard, which this heuristic can't see.",
          severity: 5,
          confidence: HEURISTIC_CONFIDENCE,
          applicability: 1,
          remediationTier: "red",
          remediation: {
            summary: "Confirm RLS is enabled on every table and review the actual policies in the Supabase dashboard.",
            fixAvailable: false,
            guidance:
              "In the Supabase dashboard, check Authentication > Policies for each table. Enable RLS and add explicit policies for select/insert/update/delete rather than leaving tables open.",
          },
        });
      }
    }

    if (input.ctx.passiveSignals.hasFirebaseClient) {
      const rulesFiles = await input.repo.glob(["firestore.rules", "storage.rules"]);
      if (rulesFiles.length === 0) {
        findings.push({
          id: "security.missing-rls:firebase",
          checkId: "security.missing-rls",
          domain: "security",
          title: "Firebase client used, no local security rules files found",
          detail:
            "A Firebase client is initialized in this repo, but no firestore.rules/storage.rules files were found. This may mean the project is running on default (open or fully-locked) rules.",
          severity: 5,
          confidence: HEURISTIC_CONFIDENCE,
          applicability: 1,
          remediationTier: "red",
          remediation: {
            summary: "Add and deploy explicit Firestore/Storage security rules.",
            fixAvailable: false,
            guidance: "Write firestore.rules/storage.rules scoping reads/writes to authenticated, authorized users, then deploy with `firebase deploy --only firestore:rules,storage`.",
          },
        });
      }
    }

    return findings;
  },
};
