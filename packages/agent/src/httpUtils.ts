/** Extracted for unit testing and reuse by both agent-test entry points. */
export function isHtmlContentType(contentType: string): boolean {
  return contentType.includes("text/html");
}
