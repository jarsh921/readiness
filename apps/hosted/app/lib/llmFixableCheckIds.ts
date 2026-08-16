/**
 * Client-side mirror of packages/scanner/src/fix/llmFixAllowlist.ts's
 * LLM_FIXABLE_CHECK_IDS — duplicated rather than imported because this file
 * is used from a "use client" component (page.tsx), and @readiness/scanner
 * pulls in Node-only deps (playwright-core, @octokit/auth-app, etc.) that
 * must never end up in the client bundle. Keep in sync with the scanner
 * package's list by hand; it's a short, stable set.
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
