/**
 * checkIds eligible for LLM-generated fixes (packages/scanner/src/fix/generateLlmFix.ts).
 * Not every yellow/red finding qualifies — only checks with a concrete
 * `locator.file` pointing at real repo source are groundable for a code
 * edit. Deliberately excluded, not just omitted:
 *
 * - security.missing-rls: needs schema/business-logic knowledge (which
 *   tables, what the authorization model should be) that the scanner never
 *   has — a guessed policy is worse than no policy.
 * - security.cors-misconfig: only has a `locator.url` (detected via live
 *   crawl), no source file to point an edit at.
 * - functional.* / accessibility.*: live/crawl-based findings, no source
 *   locator.
 * - security.missing-headers, reliability.missing-error-boundary,
 *   security.exposed-secrets, observability.no-error-monitoring,
 *   reliability.missing-ci-pipeline: already covered by deterministic fixes
 *   (computeFixesForPR.ts) — free today, no LLM call needed.
 */
export const LLM_FIXABLE_CHECK_IDS: ReadonlySet<string> = new Set([
  "reliability.n-plus-one-query",
  "reliability.external-call-no-timeout",
  "security.missing-csrf-protection",
  "security.dependency-cves",
  "reliability.missing-exception-handler-java",
  "security.missing-rate-limit",
]);
