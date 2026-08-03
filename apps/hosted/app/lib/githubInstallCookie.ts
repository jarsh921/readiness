import { randomBytes } from "node:crypto";
import { serializeSigned, parseSigned } from "./signedCookie";

export interface GithubInstallState {
  installationId: number;
  verifiedAt: number;
}

export const GITHUB_INSTALL_COOKIE_NAME = "readiness.githubInstall";
// Short-lived nonce cookie set immediately before redirecting to GitHub's
// install flow, required to be present on the callback — the CSRF
// protection for the install flow. Its mere presence (not the specific
// value) is what matters: an attacker can't forge a valid GitHub OAuth
// `code` without the real user completing the real flow on github.com, so
// requiring "this browser recently started our own connect flow" is enough
// to block a crafted callback URL sent directly to a victim. Doesn't depend
// on GitHub echoing anything back on the install redirect (unconfirmed
// whether it does), so this works regardless.
export const PENDING_INSTALL_COOKIE_NAME = "readiness.githubPendingInstall";

function isGithubInstallState(value: unknown): value is GithubInstallState {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as GithubInstallState).installationId === "number" &&
    typeof (value as GithubInstallState).verifiedAt === "number"
  );
}

export function serializeGithubInstall(state: GithubInstallState): string {
  return serializeSigned(state);
}

export function parseGithubInstall(rawCookieValue?: string): GithubInstallState | undefined {
  return parseSigned(rawCookieValue, isGithubInstallState);
}

export function createPendingInstallCookieValue(): string {
  return serializeSigned({ nonce: randomBytes(24).toString("base64url"), createdAt: Date.now() });
}

export function isValidPendingInstallCookie(rawCookieValue: string | undefined): boolean {
  return (
    parseSigned(
      rawCookieValue,
      (value): value is { nonce: string; createdAt: number } =>
        typeof value === "object" && value !== null && typeof (value as { nonce?: unknown }).nonce === "string",
    ) !== undefined
  );
}
