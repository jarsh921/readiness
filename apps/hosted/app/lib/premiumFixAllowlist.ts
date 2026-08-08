/**
 * Stands in for real billing/entitlements, which don't exist anywhere in
 * this app yet — see the LLM-fix plan. A comma-separated list of GitHub
 * owner logins (users or orgs) allowed to trigger the LLM-generated-fix
 * path, so that path can ship and be validated with a real cohort before
 * investing in an actual payment/account system. Swapping in real billing
 * later only touches this one check.
 */
export function isOwnerAllowedForLlmFixes(owner: string, allowedOwnersEnv: string | undefined): boolean {
  if (!allowedOwnersEnv) return false;
  const allowed = allowedOwnersEnv
    .split(",")
    .map((o) => o.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(owner.toLowerCase());
}
