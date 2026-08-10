import { postIssueComment, type FixResult } from "@readiness/scanner";
import { createPendingQuestion, createQuestionMarker } from "./pendingQuestions";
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

  for (const result of toPost) {
    const marker = createQuestionMarker();
    const file = result.files[0];
    const body = [
      `**AI-fix question** — \`${result.checkId}\`${file ? ` in \`${file}\`` : ""}`,
      "",
      result.reason,
      "",
      "Reply with an answer and I'll retry the fix — if there are multiple open questions on this PR, use GitHub's \"Quote reply\" on this comment so I know which one you're answering.",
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
      });
    } catch (err) {
      logWarn("lib/postLlmFixQuestions", `failed to post question for ${result.checkId}`, err);
    }
  }
}
