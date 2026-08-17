import { ScoreBadge } from "../ScoreBadge";
import { PunchList } from "../PunchList";
import { EXAMPLE_FINDINGS, EXAMPLE_SCORE } from "../../lib/exampleScan";
import { severityTier, effectiveSeverity } from "../../lib/severity";
import { SHOWCASE_REPORT_PATH, type PublicShowcasePr as ShowcasePrData } from "../../lib/showcasePr";

// GitHub's own dark-theme Primer tokens (read directly off the real PR page,
// not approximated) — this card is deliberately styled to read as an actual
// GitHub screenshot, not a SlopStopper-branded reinterpretation of one.
const GH_CANVAS = "#0d1117";
const GH_BORDER = "#3d444d";
const GH_FG = "#f0f6fc";
const GH_FG_MUTED = "#9198a1";
const GH_ACCENT = "#4493f8";
const GH_SUCCESS = "#238636";
const GH_CODE_BG = "rgba(101,108,118,0.2)";
const GH_FONT =
  '-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif,"Apple Color Emoji","Segoe UI Emoji"';
const GH_MONO_FONT = 'ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace';

// Octicons "git-pull-request" — MIT-licensed, from github/primer/octicons.
function PullRequestIcon({ color, size = 16 }: { color: string; size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill={color} aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
    </svg>
  );
}

// Octicons "person" — MIT-licensed, from github/primer/octicons. Used for
// the demo thread's human reply below instead of a real avatar image, since
// that comment is a generic stand-in, not tied to any real GitHub account.
function PersonIcon({ color, size = 20 }: { color: string; size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill={color} aria-hidden="true">
      <path d="M10.561 8.073a6.005 6.005 0 0 1 3.432 5.142.75.75 0 1 1-1.498.07 4.5 4.5 0 0 0-8.99 0 .75.75 0 1 1-1.498-.07 6.005 6.005 0 0 1 3.432-5.142 3.999 3.999 0 1 1 5.122 0ZM10.5 5a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z" />
    </svg>
  );
}

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  return `${Math.floor(months / 12)} year${Math.floor(months / 12) === 1 ? "" : "s"} ago`;
}

function ExampleFallback() {
  const severityCounts = EXAMPLE_FINDINGS.reduce(
    (acc, f) => {
      acc[severityTier(effectiveSeverity(f))]++;
      return acc;
    },
    { green: 0, yellow: 0, red: 0 },
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="font-mono text-ink-faint">example scan results</p>
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-4">
          <ScoreBadge score={EXAMPLE_SCORE} isExample />
          <p className="font-mono text-sm text-ink-dim">
            {EXAMPLE_FINDINGS.length} findings — <span className="text-tier-red">{severityCounts.red} critical</span>,{" "}
            <span className="text-tier-yellow">{severityCounts.yellow} moderate</span>,{" "}
            <span className="text-tier-green">{severityCounts.green} low</span>
          </p>
        </div>
        <PunchList findings={EXAMPLE_FINDINGS} isExample />
      </div>
    </div>
  );
}

/** One comment's avatar+header+body shell — shared by the demo Q&A thread below. The card's main (real, fetched) comment keeps its own inline markup unchanged rather than being retrofitted onto this, to avoid touching working code. */
function GithubComment({
  avatar,
  name,
  roleBadge,
  associationBadge,
  timestamp,
  children,
}: {
  avatar: React.ReactNode;
  name: string;
  roleBadge?: string;
  associationBadge?: string;
  timestamp: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-4 flex gap-3">
      {avatar}
      <div className="min-w-0 flex-1 text-sm">
        <div
          className="flex flex-wrap items-center gap-2 rounded-t-md border px-4 py-2"
          style={{ borderColor: GH_BORDER, backgroundColor: "rgba(110,118,129,0.1)" }}
        >
          <span className="font-semibold" style={{ color: GH_FG }}>
            {name}
          </span>
          {roleBadge && (
            <span className="rounded-full border px-1.5 text-xs" style={{ borderColor: GH_BORDER, color: GH_FG_MUTED }}>
              {roleBadge}
            </span>
          )}
          <span style={{ color: GH_FG_MUTED }}>commented {timestamp}</span>
          {associationBadge && (
            <span
              className="ml-auto rounded-full border px-1.5 text-xs"
              style={{ borderColor: GH_BORDER, color: GH_FG_MUTED }}
            >
              {associationBadge}
            </span>
          )}
        </div>
        <div
          className="rounded-b-md border border-t-0 px-4 py-4 text-[14px] leading-[21px]"
          style={{ borderColor: GH_BORDER, backgroundColor: GH_CANVAS, color: GH_FG }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * A static, illustrative example of the AI-fix Q&A flow (see
 * webhook/route.ts's issue_comment handling) below the card's real,
 * live-fetched comment. This exact exchange really happened on this same
 * demo repo — the bot's question, the reply, and the "pushed a fix" +
 * follow-up commit are all real, transcribed rather than invented — it's
 * just pinned here as a fixed example instead of fetched live, since the
 * real PR's actual open questions change every time it's rescanned and
 * this specific exchange is a cleaner demonstration than whatever happens
 * to be open right now. The human commenter's real GitHub username is
 * replaced with a generic placeholder since this card is public-facing.
 */
function QaDemoThread({ avatarUrl }: { avatarUrl: string }) {
  const botAvatar = (
    // eslint-disable-next-line @next/next/no-img-element -- same external, unpredictable GitHub avatar URL as the main comment above.
    <img src={avatarUrl} alt="" width={40} height={40} className="h-10 w-10 flex-shrink-0 rounded-md" />
  );
  const personAvatar = (
    <div
      className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md"
      style={{ backgroundColor: "#30363d" }}
      aria-hidden="true"
    >
      <PersonIcon color={GH_FG_MUTED} />
    </div>
  );

  return (
    <>
      <GithubComment avatar={botAvatar} name="stopslop-scanner" roleBadge="Bot" associationBadge="Author" timestamp="6 hours ago">
        <p className="font-semibold">
          AI-fix question (1 of 2) — <code style={{ fontFamily: GH_MONO_FONT }}>reliability.n-plus-one-query</code> in{" "}
          <code style={{ fontFamily: GH_MONO_FONT }}>lib/dashboard.ts</code>
        </p>
        <p className="mt-2">
          The real fix requires a batch/IN query (e.g. db.findMany({"{"} where: {"{"} id: {"{"} in: projectIds {"}"} {"}"} {"}"}
          )), but lib/db.ts&apos;s placeholder client only exposes findUnique, create, and listProjectIds — there is no
          findMany or equivalent batch method to call. I can&apos;t safely change lib/dashboard.ts alone to use a batched
          call without that method existing (it would break the build), and this task only gives me lib/dashboard.ts to
          edit. Could you confirm whether I should add a findMany-style batch method to lib/db.ts (and what its expected
          signature/behavior should be), so dashboard.ts can call it instead of looping over findUnique?
        </p>
        <p className="mt-3 text-[13px]" style={{ color: GH_FG_MUTED }}>
          Reply starting with <code style={{ fontFamily: GH_MONO_FONT }}>1:</code> and I&apos;ll retry the fix — e.g.{" "}
          <code style={{ fontFamily: GH_MONO_FONT }}>1: it&apos;s declared in apps/api/package.json</code>. This PR has
          more than one open question; you can answer several in one comment by starting each answer on its own{" "}
          <code style={{ fontFamily: GH_MONO_FONT }}>N:</code> line.
        </p>
        <label className="mt-3 flex items-start gap-2 text-[13px]" style={{ color: GH_FG_MUTED }}>
          <input type="checkbox" disabled className="mt-0.5" />
          No change needed — dismiss this finding (uncheck any time to undo)
        </label>
      </GithubComment>

      <GithubComment avatar={personAvatar} name="repo-owner" associationBadge="Owner" timestamp="2 hours ago">
        <p>
          1: Yes, please add it. Add a{" "}
          <code style={{ fontFamily: GH_MONO_FONT }}>findMany(ids: string[]): Promise&lt;Project[]&gt;</code> method to
          lib/db.ts that returns every Project whose id is in the given array (same shape as findUnique&apos;s return
          value, just as an array) — then dashboard.ts can call db.findMany(projectIds) once instead of looping over
          findUnique.
        </p>
      </GithubComment>

      <GithubComment avatar={botAvatar} name="stopslop-scanner" roleBadge="Bot" associationBadge="Author" timestamp="2 hours ago">
        <p>Thanks — pushed a fix based on that. 👍</p>
      </GithubComment>
    </>
  );
}

function GithubPrCard({ pr }: { pr: ShowcasePrData }) {
  return (
    <div style={{ fontFamily: GH_FONT }}>
      {/* Title row, styled like GitHub's own PR header */}
      <div className="mb-4 flex flex-wrap items-baseline gap-2 border-b pb-4" style={{ borderColor: GH_BORDER }}>
        <span
          className="flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold text-white"
          style={{ backgroundColor: GH_SUCCESS }}
        >
          <PullRequestIcon color="#ffffff" />
          Open
        </span>
        <h3 className="text-[20px] font-semibold leading-tight" style={{ color: GH_FG }}>
          {pr.title}
        </h3>
        <span className="text-[20px] font-light" style={{ color: GH_FG_MUTED }}>
          #{pr.prNumber}
        </span>
      </div>

      {/* The comment itself */}
      <div className="flex gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- an external, unpredictable GitHub avatar URL; next/image's domain allowlisting isn't worth it for one small decorative image */}
        <img src={pr.avatarUrl} alt="" width={40} height={40} className="h-10 w-10 flex-shrink-0 rounded-md" />
        <div className="min-w-0 flex-1 text-sm">
          <div
            className="flex flex-wrap items-center gap-2 rounded-t-md border px-4 py-2"
            style={{ borderColor: GH_BORDER, backgroundColor: "rgba(110,118,129,0.1)" }}
          >
            <span className="font-semibold" style={{ color: GH_FG }}>
              stopslop-scanner
            </span>
            <span className="rounded-full border px-1.5 text-xs" style={{ borderColor: GH_BORDER, color: GH_FG_MUTED }}>
              Bot
            </span>
            <span style={{ color: GH_FG_MUTED }}>commented {relativeTime(pr.createdAt)}</span>
          </div>

          <div
            className="rounded-b-md border border-t-0 px-4 py-4 text-[14px] leading-[21px]"
            style={{ borderColor: GH_BORDER, backgroundColor: GH_CANVAS, color: GH_FG }}
          >
            <p>
              Opened automatically by{" "}
              <a
                href="https://github.com/apps/stopslop-scanner"
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: GH_ACCENT }}
                className="hover:underline"
              >
                SlopStopper
              </a>{" "}
              after a scan.
            </p>

            <p className="mt-4 font-semibold">Addresses:</p>
            <ul className="ml-6 mt-1 list-disc">
              {pr.addresses.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>

            {pr.filesChanged.length > 0 && (
              <p className="mt-4">
                Files changed:{" "}
                {pr.filesChanged.map((file, i) => (
                  <span key={file}>
                    <code
                      className="rounded px-[0.4em] py-[0.2em] text-[85%]"
                      style={{ backgroundColor: GH_CODE_BG, fontFamily: GH_MONO_FONT }}
                    >
                      {file}
                    </code>
                    {i < pr.filesChanged.length - 1 ? ", " : ""}
                  </span>
                ))}
              </p>
            )}

            {pr.lockfileWarning && (
              <p className="mt-4" style={{ color: "#d29922" }}>
                {pr.lockfileWarning}
              </p>
            )}

            {pr.aiFixes.length > 0 && (
              <>
                <hr className="my-4" style={{ borderColor: GH_BORDER }} />
                <p className="font-semibold">
                  AI-generated fixes ({pr.aiFixes.length}) — review carefully, these were written by an LLM, not a template:
                </p>
                <ul className="ml-6 mt-1 list-disc">
                  {pr.aiFixes.map((fix, i) => (
                    <li key={i}>
                      <code
                        className="rounded px-[0.4em] py-[0.2em] text-[85%]"
                        style={{ backgroundColor: GH_CODE_BG, fontFamily: GH_MONO_FONT }}
                      >
                        {fix.files}
                      </code>{" "}
                      — {fix.summary}
                    </li>
                  ))}
                </ul>
              </>
            )}

            <hr className="my-4" style={{ borderColor: GH_BORDER }} />
            <details>
              <summary className="cursor-pointer select-none font-semibold" style={{ color: GH_FG }}>
                Full scan results — {pr.readinessScore}% readiness, {pr.findingCount} findings
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                {pr.findingsSections.length > 0 && <p style={{ color: GH_FG_MUTED }}>✅ fixed in this PR · ⬜ still outstanding</p>}
                {pr.findingsSections.map((section) => (
                  <div key={section.domain}>
                    <p className="font-semibold" style={{ color: GH_FG }}>
                      {section.domain}
                    </p>
                    <ul className="ml-6 mt-1 list-disc">
                      {section.items.map((item, i) => (
                        <li key={i}>
                          <span aria-hidden="true">{item.resolved ? "✅" : "⬜"} {item.severityEmoji}</span> {item.title}
                          {item.detail && <span style={{ color: GH_FG_MUTED }}> — {item.detail}</span>}
                          {item.nudge && (
                            <>
                              {" — "}
                              <a href={item.nudge.url} target="_blank" rel="noopener noreferrer" style={{ color: GH_ACCENT }} className="hover:underline">
                                {item.nudge.text}
                              </a>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </details>
            <p className="mt-3">
              📊{" "}
              <a href={SHOWCASE_REPORT_PATH} target="_blank" rel="noopener noreferrer" style={{ color: GH_ACCENT }} className="hover:underline">
                View the full report
              </a>
            </p>
          </div>
        </div>
      </div>

      <QaDemoThread avatarUrl={pr.avatarUrl} />
    </div>
  );
}

interface ShowcasePrProps {
  /**
   * Fetched server-side (see app/page.tsx) and passed straight through —
   * no client fetch here at all. Previously this component fetched
   * /api/showcase-pr itself on mount, which meant every page load rendered
   * ExampleFallback first and swapped to the real PR only once that
   * resolved — a visible flash of the old static content on anything
   * slower than a warm CDN cache hit. null means the server-side fetch
   * genuinely found nothing to show (not "still loading" — there's no such
   * state anymore), same as the old fetch-failed case.
   */
  initialData: ShowcasePrData | null;
}

/**
 * Shows a real fix PR (see lib/showcasePr.ts) instead of a static mock —
 * styled to look like an actual GitHub PR comment (colors/fonts/spacing
 * read directly off a real GitHub page — see GithubPrCard's constants),
 * not reinterpreted in the site's own theme, since the point is showing
 * visitors something that reads as "this is really GitHub." Falls back to
 * the exact same static example this replaced whenever the real PR isn't
 * available or couldn't be fetched/parsed — a landing page that quietly
 * falls back is always better than one with a broken hero section.
 */
export function ShowcasePr({ initialData }: ShowcasePrProps) {
  const pr = initialData;

  if (!pr) return <ExampleFallback />;

  return (
    <div className="flex flex-col gap-3">
      <p className="font-mono text-ink-faint">a real PR SlopStopper opened</p>
      <div className="rounded-md border p-4 sm:p-6" style={{ borderColor: GH_BORDER, backgroundColor: GH_CANVAS }}>
        <GithubPrCard pr={pr} />
      </div>
    </div>
  );
}
