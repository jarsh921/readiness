"use client";

import { useState } from "react";

interface CreateFixPrResponse {
  opened: boolean;
  reused?: boolean;
  prUrl?: string;
  reason?: string;
  filesChanged?: string[];
  llmFixesIncluded?: boolean;
  llmFixesSkippedReason?: string;
  llmFixesUpgradeRequired?: boolean;
}

export function CreateFixPrPanel({
  githubRepo,
  fixAvailableCount,
  llmFixableCount,
}: {
  githubRepo?: string;
  fixAvailableCount: number;
  llmFixableCount: number;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<CreateFixPrResponse | undefined>();
  // Always offered — there's no account/entitlement status to check from the
  // client yet (see entitlements.ts), the server is the sole
  // authority on whether this account can actually use it. An unenrolled
  // account still gets its normal free PR; the response just explains why
  // the AI fixes weren't added.
  const [includeLlmFixes, setIncludeLlmFixes] = useState(false);

  // Render whenever EITHER path has something to offer — a repo with zero
  // template-fixable findings but several LLM-fixable ones (e.g. only
  // missing-timeout/rate-limit findings) still needs this panel, just
  // without a deterministic default fix count.
  if (!githubRepo || (fixAvailableCount === 0 && llmFixableCount === 0)) return null;

  const [owner, repo] = githubRepo.split("/");

  async function handleOpenPr() {
    setLoading(true);
    setError(undefined);
    setResult(undefined);

    try {
      const response = await fetch("/api/github/create-fix-pr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner, repo, includeLlmFixes }),
      });

      // A platform-level failure (function timeout, gateway error) returns
      // an HTML/plain-text page, not JSON — response.json() would throw an
      // opaque "Unexpected token..." parse error on that. Read the body as
      // text first and parse it ourselves so that case gets a readable
      // message instead. Found live: this genuinely happened (a real
      // 120s function timeout on a large repo with AI fixes enabled).
      const raw = await response.text();
      let data: CreateFixPrResponse & { error?: string };
      try {
        data = JSON.parse(raw);
      } catch {
        setError(
          response.ok
            ? "The server returned an unexpected response. Try again in a moment."
            : `The request failed (${response.status}) before it could finish — this can happen on a large repo with AI fixes enabled. Try again, or uncheck AI-generated fixes and open a plain fix PR instead.`,
        );
        return;
      }

      if (!response.ok) {
        setError(data.error ?? "Couldn't open a fix PR.");
        return;
      }
      setResult(data as CreateFixPrResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open a fix PR.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
      <div>
        <p className="text-sm font-medium text-ink">Open a PR with the auto-fixes</p>
        <p className="mt-1 text-xs text-ink-faint">
          {fixAvailableCount > 0 ? (
            <>
              Opens a real pull request on <span className="font-mono">{githubRepo}</span> with {fixAvailableCount} safe, file-level fix
              {fixAvailableCount === 1 ? "" : "es"} — review and merge it yourself.
            </>
          ) : (
            <>
              No template fixes for this scan, but <span className="font-mono">{githubRepo}</span> has {llmFixableCount} finding
              {llmFixableCount === 1 ? "" : "s"} an AI-generated fix could address — check the box below to include{" "}
              {llmFixableCount === 1 ? "it" : "them"}.
            </>
          )}
        </p>
      </div>

      <label className="flex items-center gap-2 text-xs text-ink-dim">
        <input
          type="checkbox"
          checked={includeLlmFixes}
          onChange={(e) => setIncludeLlmFixes(e.target.checked)}
          className="h-3.5 w-3.5 accent-tier-green"
        />
        Also include AI-generated fixes (beta) — for findings with no template fix, reviewed by you before merge
      </label>

      {llmFixableCount > 0 && (
        <p className="rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs text-ink-faint">
          This is a one-time run. <a href="/account#plans" className="text-ink-dim underline underline-offset-2">Subscribe</a> and we&apos;ll
          open AI-fix PRs like this automatically every time we scan {githubRepo} — on every push and pull request, no action needed.
        </p>
      )}

      <button
        type="button"
        onClick={handleOpenPr}
        disabled={loading || (fixAvailableCount === 0 && !includeLlmFixes)}
        className="self-start rounded-lg border border-tier-green/40 bg-tier-green-dim px-4 py-2 text-sm font-medium text-tier-green transition-opacity enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
      >
        {loading
          ? "Opening PR…"
          : fixAvailableCount > 0
            ? `Open PR with ${fixAvailableCount} auto-fix${fixAvailableCount === 1 ? "" : "es"}`
            : "Open PR with AI-generated fixes"}
      </button>

      {error && <p className="rounded-lg border border-tier-red/40 bg-tier-red-dim px-3 py-2 text-xs text-tier-red">{error}</p>}

      {result?.prUrl && (
        <p
          className={
            result.opened
              ? "rounded-lg border border-tier-green/40 bg-tier-green-dim px-3 py-2 text-xs text-tier-green"
              : "rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs text-ink-dim"
          }
        >
          {result.opened ? "Opened " : "Already open: "}
          <a href={result.prUrl} target="_blank" rel="noreferrer" className="underline">
            {result.prUrl}
          </a>
          {result.llmFixesIncluded && " — includes AI-generated fixes"}
        </p>
      )}

      {result && !result.prUrl && (
        <p className="rounded-lg border border-tier-yellow/40 bg-tier-yellow-dim px-3 py-2 text-xs text-tier-yellow">{result.reason}</p>
      )}

      {includeLlmFixes && result?.llmFixesSkippedReason && (
        <p className="rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs text-ink-dim">
          {result.llmFixesSkippedReason}
          {result.llmFixesUpgradeRequired && (
            <>
              {" "}
              <a href="/account#plans" className="underline underline-offset-2">
                See plans
              </a>
              .
            </>
          )}
        </p>
      )}
    </div>
  );
}
