export interface TaggedReply {
  questionNumber: number;
  text: string;
}

// A line tags a question by wrapping the number ("#2", "[2]") or by leading
// with a bare number, separated from the answer text by punctuation (":",
// ".", ")", "-", in any spacing — "2:", "2 - ", "2." all count) or, failing
// that, by plain whitespace ("2 answer"). Found live that requiring
// punctuation right after the digits (no earlier version) rejected how
// people actually type — "2 - answer" and "4 answer" both got missed and
// fell through to the ambiguous-reply clarification instead of matching.
// The trade-off this accepts: a sentence that happens to start with a
// number matching a currently-open question ("5 packages need updating")
// now parses as tagging question 5. That's a real but bounded and
// recoverable risk — it only fires for numbers that are actually open
// questions on this PR, and a genuinely unrelated answer just gets
// re-declined by the model rather than corrupting anything.
const TAG_LINE_PATTERN = /^\s*(?:(?:#|\[)(\d{1,3})\]?|(\d{1,3}))(?:\s*[:.)-]\s*|\s+)(.*)$/;

/**
 * Splits a reply into per-question segments using each question's own
 * visible number (see postLlmFixQuestions.ts's "N of M" heading — a line
 * starting with "2:" answers question 2). Supports answering more than one
 * open question in a single comment: each recognized "N:" line starts a new
 * segment, and any following lines (up to the next recognized tag) are
 * appended to that segment's text.
 *
 * Returns [] if the reply contains no line tagging a currently-open question
 * number — the caller decides what that means: auto-match the one open
 * question if there's only one, or ask the user to clarify if there are
 * several (see webhook/route.ts's handleIssueCommentEvent). This function
 * never guesses on its own.
 */
export function parseTaggedReplies(replyText: string, validNumbers: ReadonlySet<number>): TaggedReply[] {
  const lines = replyText.split("\n");
  const segments: TaggedReply[] = [];
  let current: TaggedReply | undefined;

  for (const line of lines) {
    const match = line.match(TAG_LINE_PATTERN);
    const questionNumber = match ? Number(match[1] ?? match[2]) : undefined;
    if (questionNumber !== undefined && validNumbers.has(questionNumber)) {
      current = { questionNumber, text: match![3] };
      segments.push(current);
    } else if (current) {
      current.text += (current.text ? "\n" : "") + line;
    }
  }

  return segments.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text.length > 0);
}
