import { serializeSigned as serializeSignedValue, parseSigned } from "./signedCookie";

export interface TrialState {
  count: number;
  firstSeen: number;
}

export const FREE_RUN_LIMIT = 3;
export const TRIAL_COOKIE_NAME = "readiness.agentTestTrial";

function isTrialState(value: unknown): value is TrialState {
  return typeof value === "object" && value !== null && typeof (value as TrialState).count === "number" && typeof (value as TrialState).firstSeen === "number";
}

export function serializeSigned(state: TrialState): string {
  return serializeSignedValue(state);
}

/** Any parse/verify failure (missing cookie, tampered value, missing secret) returns {count: 0, ...} rather than throwing — a bad cookie should never crash the request, just reset the trial count. */
export function parseTrialState(rawCookieValue?: string): TrialState {
  return parseSigned(rawCookieValue, isTrialState) ?? { count: 0, firstSeen: Date.now() };
}

export function remainingRuns(state: TrialState): number {
  return Math.max(0, FREE_RUN_LIMIT - state.count);
}
