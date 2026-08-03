// Control fixture: fully tested, not sensitive, no external call — should
// never surface a coverage-report-analysis finding regardless of the report.
export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
