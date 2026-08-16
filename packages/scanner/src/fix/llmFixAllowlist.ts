/**
 * checkIds eligible for LLM-generated fixes (packages/scanner/src/fix/generateLlmFix.ts).
 * Most checks here have a concrete `locator.file` pointing at real repo
 * source, directly groundable for a code edit. Six
 * (LLM_FIXABLE_WITHOUT_FILE_LOCATOR, below) don't — see its own comment.
 * Deliberately excluded, not just omitted:
 *
 * - security.missing-rls, reliability.in-memory-session-store: both need
 *   real infrastructure/business knowledge the scanner never has (which
 *   tables and authorization model; which Redis/Postgres/etc. the app
 *   actually has available) — a guessed answer risks being worse than no
 *   fix. Unlike CORS below, this isn't "ask one question and unblock" —
 *   stays manual.
 * - functional.missing-compression: not application code in the general
 *   case — usually a CDN/server config setting outside the repo entirely.
 *   Nothing here to safely template or hand to an LLM.
 * - security.missing-headers, reliability.missing-error-boundary,
 *   security.exposed-secrets, observability.no-error-monitoring,
 *   reliability.missing-ci-pipeline, reliability.missing-process-crash-handler:
 *   already covered by deterministic fixes (computeFixesForPR.ts) — free
 *   today, no LLM call needed.
 * - functional.generic-error-page: PARTIALLY covered by a deterministic
 *   fix — only the Next.js-specific finding variant (id ending ":next")
 *   gets one; every other framework has no fixed scaffold convention to
 *   target and stays manual (yellow) rather than being handed to an LLM,
 *   since "add a 404 page matching your design" needs visual/brand
 *   judgment a code-only fix can't safely make.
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
  "security.insecure-cookies",
  "functional.console-errors",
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
 *
 * security.insecure-cookies and functional.console-errors are the same
 * shape as broken-links/form-no-validation — no ambiguous business decision
 * to ask about, just "find where this is set/thrown and fix it," which the
 * model's read_file/list_files exploration is well suited for.
 */
export const LLM_FIXABLE_WITHOUT_FILE_LOCATOR: ReadonlySet<string> = new Set([
  "functional.broken-links",
  "functional.form-no-validation",
  "accessibility.axe-violations",
  "security.cors-misconfig",
  "security.insecure-cookies",
  "functional.console-errors",
]);
