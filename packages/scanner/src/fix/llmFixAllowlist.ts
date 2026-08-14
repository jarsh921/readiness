/**
 * checkIds eligible for LLM-generated fixes (packages/scanner/src/fix/generateLlmFix.ts).
 * Most checks here have a concrete `locator.file` pointing at real repo
 * source, directly groundable for a code edit. Three
 * (LLM_FIXABLE_WITHOUT_FILE_LOCATOR, below) don't — see its own comment.
 * Deliberately excluded, not just omitted:
 *
 * - security.missing-rls: needs schema/business-logic knowledge (which
 *   tables, what the authorization model should be) that the scanner never
 *   has — a guessed policy is worse than no policy.
 * - security.cors-misconfig: only has a `locator.url` (detected via live
 *   crawl). Unlike the three in LLM_FIXABLE_WITHOUT_FILE_LOCATOR, this one
 *   stays excluded even though the same explore-to-find-the-file approach
 *   could technically apply — the actual blocker is CORS policy being a
 *   business decision (which origins should be trusted) the scanner has no
 *   way to infer, not the missing file.
 * - security.missing-headers, reliability.missing-error-boundary,
 *   security.exposed-secrets, observability.no-error-monitoring,
 *   reliability.missing-ci-pipeline: already covered by deterministic fixes
 *   (computeFixesForPR.ts) — free today, no LLM call needed.
 * - functional.missing-test-coverage: NOT excluded, but deliberately not
 *   in this allowlist either — it has no locator.file at all (repo-wide,
 *   not tied to one file) so generateLlmFix.ts's rewrite-one-file contract
 *   doesn't fit. Handled by its own dedicated flow, writeTestSuiteFix.ts,
 *   called directly by computeFixPR.ts alongside (not through) this
 *   allowlist's dispatch.
 */
export const LLM_FIXABLE_CHECK_IDS: ReadonlySet<string> = new Set([
  "reliability.n-plus-one-query",
  "reliability.external-call-no-timeout",
  "security.missing-csrf-protection",
  "security.dependency-cves",
  "reliability.missing-exception-handler-java",
  "security.missing-rate-limit",
  "functional.broken-links",
  "functional.form-no-validation",
  "accessibility.axe-violations",
]);

/**
 * Subset of LLM_FIXABLE_CHECK_IDS whose findings are live/crawl-based and
 * never carry a `locator.file` — only a `locator.url` (and sometimes a CSS
 * `selector`). For these, generateLlmFix.ts lets the model locate the real
 * source file itself via the read_file/list_files tools (guided by the
 * finding's URL/selector, and — on a retry — a developer's answer to a
 * question posted on the fix PR) instead of skipping immediately the way a
 * missing locator.file used to mean. Every OTHER allowlisted check is
 * assumed to always carry a locator.file; if one somehow doesn't, that's an
 * unexpected scanner-side gap, not something worth spending LLM budget
 * exploring blindly for — generateLlmFix.ts still skips those immediately.
 */
export const LLM_FIXABLE_WITHOUT_FILE_LOCATOR: ReadonlySet<string> = new Set([
  "functional.broken-links",
  "functional.form-no-validation",
  "accessibility.axe-violations",
]);
