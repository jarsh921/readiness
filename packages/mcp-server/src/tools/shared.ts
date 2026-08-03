// Deliberately no explicit return-type annotation on the tool handler
// functions that use this — the real MCP SDK's expected callback return
// type is a complex zod-schema-derived union, and giving handlers their own
// separately-declared return type broke registerTool's overload matching
// (TypeScript checks an already-resolved named type differently than it
// checks a literal returned in context). Both success and error paths
// include isError explicitly (rather than omitting it on success) so
// callers can always read result.isError without a type-narrowing dance.
export function errorResult(message: string) {
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}
