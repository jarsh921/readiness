// Seeded issue: no AbortController/timeout/signal near this call.
export async function fetchExternalStatus(): Promise<unknown> {
  const response = await fetch("https://example.com/status");
  return response.json();
}
