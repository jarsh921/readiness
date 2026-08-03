// Seeded issue: this call has nothing configured to bound how long it waits —
// reliability.external-call-no-timeout should flag it with a real file+line
// locator, giving the coverage-report-analysis check a real "flagged" signal
// to correlate against (this path isn't otherwise sensitive by path/content).
export async function fetchExternalStatus(): Promise<unknown> {
  const response = await fetch("https://example.com/status");
  return response.json();
}
