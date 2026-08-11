/**
 * The exact markdown task-list line every AI-fix question comment ends
 * with. GitHub renders a `- [ ]` list item as a real, clickable checkbox —
 * toggling it (by anyone with access, not just the comment's author) edits
 * that comment's raw body in place and fires `issue_comment.edited`, the
 * same mechanism Dependabot's "Reopen this PR" / "Cancel this update"
 * comment commands rely on. This is the only interactive control GitHub
 * comments actually support; there's no real button. A genuine toggle —
 * checking dismisses, unchecking undoes it — since GitHub itself lets
 * anyone flip the box back at any time regardless of what the label says,
 * so the label has to be honest about that rather than claim permanence.
 */
export const DISMISS_CHECKBOX_LINE = "- [ ] No change needed — dismiss this finding (uncheck any time to undo)";

const DISMISS_CHECKBOX_STATE_PATTERN = /^- \[([ xX])\] No change needed — dismiss this finding/m;

export type DismissCheckboxTransition = "checked" | "unchecked" | "none";

/**
 * Which way (if either) the dismiss checkbox moved between a comment's
 * previous body (`changes.body.from` on an `issue_comment.edited` webhook
 * payload) and its current one. "none" covers every case that isn't a real
 * state flip: no previous body at all (not an edit), the checkbox line
 * missing from either body, or an edit elsewhere in the comment that left
 * the checkbox's own state untouched.
 */
export function dismissCheckboxTransition(oldBody: string | undefined, newBody: string): DismissCheckboxTransition {
  if (!oldBody) return "none";
  const oldMatch = oldBody.match(DISMISS_CHECKBOX_STATE_PATTERN);
  const newMatch = newBody.match(DISMISS_CHECKBOX_STATE_PATTERN);
  if (!oldMatch || !newMatch) return "none";
  const wasChecked = oldMatch[1] !== " ";
  const isChecked = newMatch[1] !== " ";
  if (!wasChecked && isChecked) return "checked";
  if (wasChecked && !isChecked) return "unchecked";
  return "none";
}
