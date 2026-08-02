// Seeded issue: this call has nothing configured to bound how long it waits.
export async function fetchExternalStatus(): Promise<unknown> {
  const response = await fetch("https://example.com/status");
  return response.json();
}

// NOT a seeded issue: the timeout lives on a shared options object passed
// by reference, not textually adjacent to the call itself. Proves the
// timeout-heuristic's whole-file identifier-proximity check works.
const REQUEST_OPTIONS = { signal: AbortSignal.timeout(5000) };

export async function fetchExternalStatusWithSharedOptions(): Promise<unknown> {
  const response = await fetch("https://example.com/other-status", REQUEST_OPTIONS);
  return response.json();
}
