import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";

const HEURISTIC_CONFIDENCE = 0.35;

// Best-effort locator lookup, not part of the core detection logic above —
// if no init file can be found, the finding still fires, just without a
// locator (same as before this was added).
const SOURCE_GLOBS = ["**/*.{ts,tsx,js,jsx}", "!**/*.test.*", "!**/*.spec.*", "!dist/**", "!.next/**"];
const SUPABASE_INIT = /createClient\s*\(/;
const FIREBASE_INIT = /initializeApp\s*\(/;
const FIREBASE_IMPORT = /from\s+["']firebase(\/app)?["']|require\(\s*["']firebase(\/app)?["']\s*\)|from\s+["']firebase-admin["']|require\(\s*["']firebase-admin["']\s*\)/;

async function findSupabaseClientFile(repo: RepoHandle): Promise<string | undefined> {
  const files = await repo.glob(SOURCE_GLOBS);
  for (const file of files) {
    const content = await repo.readFile(file);
    if (content && content.includes("@supabase/supabase-js") && SUPABASE_INIT.test(content)) return file;
  }
  return undefined;
}

async function findFirebaseInitFile(repo: RepoHandle): Promise<string | undefined> {
  const files = await repo.glob(SOURCE_GLOBS);
  for (const file of files) {
    const content = await repo.readFile(file);
    if (content && FIREBASE_IMPORT.test(content) && FIREBASE_INIT.test(content)) return file;
  }
  return undefined;
}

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
      // "**/" prefixed (which also matches zero leading segments, so a
      // root-level supabase/ still matches) so this still finds policy
      // files when someone zips/selects a whole monorepo instead of the
      // specific app directory.
      const policyFiles = await input.repo.glob(["**/supabase/migrations/**/*.sql", "**/supabase/**/*.sql"]);
      if (policyFiles.length === 0) {
        const initFile = await findSupabaseClientFile(input.repo);
        findings.push({
          id: "security.missing-rls:supabase",
          checkId: "security.missing-rls",
          domain: "security",
          title: "Supabase client used, no local RLS policy files found",
          detail:
            "A Supabase client is initialized in this repo, but no SQL migration/policy files were found under supabase/. This may mean row-level security is unconfigured — or it may just be configured directly in the Supabase dashboard, which this heuristic can't see.",
          severity: 10,
          confidence: HEURISTIC_CONFIDENCE,
          applicability: 1,
          remediationTier: "red",
          remediation: {
            summary: "Confirm RLS is enabled on every table and review the actual policies in the Supabase dashboard.",
            fixAvailable: false,
            guidance:
              "In the Supabase dashboard, check Authentication > Policies for each table. Enable RLS and add explicit policies for select/insert/update/delete rather than leaving tables open.",
          },
          locator: initFile ? { file: initFile } : undefined,
        });
      }
    }

    if (input.ctx.passiveSignals.hasFirebaseClient) {
      const rulesFiles = await input.repo.glob(["**/firestore.rules", "**/storage.rules"]);
      if (rulesFiles.length === 0) {
        const initFile = await findFirebaseInitFile(input.repo);
        findings.push({
          id: "security.missing-rls:firebase",
          checkId: "security.missing-rls",
          domain: "security",
          title: "Firebase client used, no local security rules files found",
          detail:
            "A Firebase client is initialized in this repo, but no firestore.rules/storage.rules files were found. This may mean the project is running on default (open or fully-locked) rules.",
          severity: 10,
          confidence: HEURISTIC_CONFIDENCE,
          applicability: 1,
          remediationTier: "red",
          remediation: {
            summary: "Add and deploy explicit Firestore/Storage security rules.",
            fixAvailable: false,
            guidance: "Write firestore.rules/storage.rules scoping reads/writes to authenticated, authorized users, then deploy with `firebase deploy --only firestore:rules,storage`.",
          },
          locator: initFile ? { file: initFile } : undefined,
        });
      }
    }

    return findings;
  },
};
