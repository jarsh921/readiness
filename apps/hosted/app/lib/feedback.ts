const FEEDBACK_EMAIL = "support@exclusiveaccess.com";

/** Pre-fills a mailto: with scan context (target + score) when available, so reports come in with something to triage against. */
export function buildFeedbackMailto(details?: string): string {
  const subject = encodeURIComponent("SlopStopper feedback");
  const body = details ? `&body=${encodeURIComponent(details)}` : "";
  return `mailto:${FEEDBACK_EMAIL}?subject=${subject}${body}`;
}
