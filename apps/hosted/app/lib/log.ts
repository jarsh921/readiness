// Centralized so swapping in a real error-monitoring service (Sentry, etc.)
// later only touches this one file instead of every call site. For now this
// just gets errors into Vercel's Runtime Logs, which previously captured
// nothing — every route caught its own errors and returned a clean message
// to the client without ever logging server-side.
export function logError(scope: string, message: string, err: unknown): void {
  console.error(`[${scope}] ${message}`, err);
}

export function logWarn(scope: string, message: string, detail?: unknown): void {
  if (detail === undefined) {
    console.warn(`[${scope}] ${message}`);
  } else {
    console.warn(`[${scope}] ${message}`, detail);
  }
}
