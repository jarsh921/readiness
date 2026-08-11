/**
 * The exact markdown task-list line every AI-fix question comment ends
 * with. GitHub renders a `- [ ]` list item as a real, clickable checkbox —
 * toggling it (by anyone with access, not just the comment's author) edits
 * that comment's raw body in place and fires `issue_comment.edited`, the
 * same mechanism Dependabot's "Reopen this PR" / "Cancel this update"
 * comment commands rely on. This is the only interactive control GitHub
 * comments actually support; there's no real button.
 */
export const DISMISS_CHECKBOX_LINE = "- [ ] No change needed — dismiss this finding (I won't flag or ask about it again)";

const DISMISS_CHECKBOX_STATE_PATTERN = /^- \[([ xX])\] No change needed — dismiss this finding/m;

/**
 * True only when the dismiss checkbox transitions from unchecked to checked
 * between a comment's previous body (`changes.body.from` on an
 * `issue_comment.edited` webhook payload) and its current one — never true
 * if the line was already checked, wasn't present in the old body at all,
 * or got unchecked. Deliberately checks the transition, not just the
 * current state, so re-editing an already-dismissed comment for any other
 * reason doesn't re-trigger a dismissal.
 */
export function dismissCheckboxWasJustChecked(oldBody: string | undefined, newBody: string): boolean {
  if (!oldBody) return false;
  const oldMatch = oldBody.match(DISMISS_CHECKBOX_STATE_PATTERN);
  const newMatch = newBody.match(DISMISS_CHECKBOX_STATE_PATTERN);
  if (!oldMatch || !newMatch) return false;
  const wasChecked = oldMatch[1] !== " ";
  const isChecked = newMatch[1] !== " ";
  return !wasChecked && isChecked;
}
