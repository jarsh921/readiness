import { postIssueComment, type FixResult } from "@readiness/scanner";
import { createPendingQuestion, createQuestionMarker } from "./pendingQuestions";
import { DISMISS_CHECKBOX_LINE } from "./dismissCheckbox";
import { logWarn } from "./log";

// Same spirit as create-fix-pr/route.ts's MAX_LLM_FINDINGS_PER_PR — bounds
// how many comments one PR can accumulate, so a repo with a couple dozen
// declined findings doesn't produce a wall of questions.
const MAX_QUESTIONS_PER_PR = 5;

export interface PostLlmFixQuestionsInput {
  token: string;
  owner: string;
  repo: string;
  prNumber: number;
  accountId: number;
  llmFixResults: FixResult[];
}

/**
 * Posts a GitHub PR comment for each finding the model declined with its own
 * judgment call (`declineNeedsHumanInput` — never for a structural guardrail
 * skip like "file too large" or "budget exhausted", which no answer could
 * unblock), and records a pending_llm_fix_questions row so a reply can later
 * be matched back to it (see github/webhook/route.ts's issue_comment
 * handling). Deliberately its own function, not inlined in the manual
 * create-fix-pr route — the planned automatic-fix-on-every-push follow-on
 * will open PRs through this same path and should get Q&A support by
 * calling this function too, not by duplicating this logic.
 *
 * Best-effort per question: a failed post/DB-write for one finding is
 * logged and skipped rather than aborting the rest — the PR itself has
 * already been created successfully by the time this runs.
 */
export async function postLlmFixQuestions(input: PostLlmFixQuestionsInput): Promise<void> {
  const questionWorthy = input.llmFixResults.filter((r) => r.declineNeedsHumanInput && r.reason && r.findingId);
  const toPost = questionWorthy.slice(0, MAX_QUESTIONS_PER_PR);

  for (let i = 0; i < toPost.length; i++) {
    const result = toPost[i];
    const questionNumber = i + 1;
    const marker = createQuestionMarker();
    const file = result.files[0];
    // Not "use Quote reply to disambiguate" — found live that GitHub's Quote
    // reply strips the hidden marker below entirely (it quotes the
    // rendered comment, not its raw source), so that never actually worked
    // as a disambiguation mechanism. The reliable match is this question's
    // own number: a reply that starts with "N:" is parsed and matched
    // exactly (see lib/replyTags.ts), in any order, and one comment can
    // answer several questions at once by starting each answer on its own
    // "N:" line. A reply with no number only auto-matches when this is the
    // only question still open; otherwise the webhook posts a clarifying
    // comment asking for the number rather than guessing.
    const body = [
      `**AI-fix question${toPost.length > 1 ? ` (${questionNumber} of ${toPost.length})` : ""}** — \`${result.checkId}\`${file ? ` in \`${file}\`` : ""}`,
      "",
      result.reason,
      "",
      toPost.length > 1
        ? `Reply starting with \`${questionNumber}:\` and I'll retry the fix — e.g. \`${questionNumber}: it's declared in apps/api/package.json\`. This PR has more than one open question; you can answer several in one comment by starting each answer on its own \`N:\` line.`
        : "Reply with an answer and I'll retry the fix.",
      "",
      DISMISS_CHECKBOX_LINE,
      `<!-- readiness-question:${marker} -->`,
    ].join("\n");

    try {
      const { commentId } = await postIssueComment({ token: input.token, owner: input.owner, repo: input.repo, prNumber: input.prNumber, body });
      await createPendingQuestion({
        accountId: input.accountId,
        owner: input.owner,
        repo: input.repo,
        prNumber: input.prNumber,
        // filtered above: findingWorthy only keeps results with r.findingId set
        findingId: result.findingId!,
        commentId,
        marker,
        questionNumber,
      });
    } catch (err) {
      logWarn("lib/postLlmFixQuestions", `failed to post question for ${result.checkId}`, err);
    }
  }
}
