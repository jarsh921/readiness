/**
 * checkIds eligible for LLM-generated fixes (packages/scanner/src/fix/generateLlmFix.ts).
 * Most checks here have a concrete `locator.file` pointing at real repo
 * source, directly groundable for a code edit. Four
 * (LLM_FIXABLE_WITHOUT_FILE_LOCATOR, below) don't — see its own comment.
 * Deliberately excluded, not just omitted:
 *
 * - security.missing-rls: needs schema/business-logic knowledge (which
 *   tables, what the authorization model should be) that the scanner never
 *   has — a guessed policy is worse than no policy. Unlike CORS below, this
 *   isn't "ask one question and unblock" — a real answer here is a full
 *   authorization model across potentially many tables, too much to safely
 *   extract from a PR-comment reply and turn into security-critical policy
 *   code. Stays manual.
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
 * - functional.coverage-report-analysis: DOES have a locator.file, but isn't
 *   wired to any fix path yet — the fix here is "write a test targeting
 *   this specific already-identified file," a capability
 *   writeTestSuiteFix.ts doesn't have (it only explores to find something
 *   worth testing in a repo with zero tests). Tracked separately, not a
 *   generateLlmFix.ts single-file-rewrite fit either.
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
  "security.cors-misconfig",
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
 *
 * security.cors-misconfig is included here too, but for it the question the
 * model is most likely to end up asking isn't "which file" — it's "which
 * origins are trusted" (a business decision, not something guessable from
 * source). FIX_SYSTEM_PROMPT's "never fabricate a plausible-sounding value"
 * instruction (llmFixClient.ts) exists specifically so this doesn't invent a
 * domain name instead of asking.
 */
export const LLM_FIXABLE_WITHOUT_FILE_LOCATOR: ReadonlySet<string> = new Set([
  "functional.broken-links",
  "functional.form-no-validation",
  "accessibility.axe-violations",
  "security.cors-misconfig",
]);
