import { logWarn } from "./log";

// The landing page shows a real, live fix PR instead of a static mock — but
// only ever from this one specific, public, owner-controlled demo repo.
// Deliberately hardcoded, not derived from any real customer's activity:
// every account's own fix PRs go through this exact same computeFixPR.ts
// code path, and those can be (and usually are) against private repos —
// showing "whichever PR most recently opened" would leak a real customer's
// findings onto the public marketing page. This is the one repo that's
// safe to show because it's ours and it's already public.
export const SHOWCASE_OWNER = "jarsh921";
export const SHOWCASE_REPO = "slopstopper-demo";

// The landing page links to this instead of the reportUrl parsed out of the
// PR body below — that one is the real, absolute URL GitHub already shows in
// the merged PR comment (owner's username and all), but the marketing page's
// own "View the full report" link should stay username-free.
export const SHOWCASE_REPORT_PATH = "/report/demo";

export interface ShowcasePrAiFix {
  files: string;
  summary: string;
}

export interface ShowcasePrFindingItem {
  resolved: boolean;
  /** The literal emoji character (🔴/🟡/🟢) — rendered as-is rather than translated to a color name and back. */
  severityEmoji: string;
  title: string;
  /** Remediation-effort label ("auto-fixable", "guided fix", "needs a decision") — only present when NOT resolved. */
  detail?: string;
  /** The "want this fixed too?" upgrade nudge — only ever present on a free-tier account's own manually-opened PR, never on the automatic showcase PR, but parsed for completeness. */
  nudge?: { text: string; url: string };
}

export interface ShowcasePrDomainSection {
  domain: string;
  items: ShowcasePrFindingItem[];
}

export interface ShowcasePr {
  owner: string;
  repo: string;
  prNumber: number;
  prUrl: string;
  title: string;
  avatarUrl: string;
  createdAt: string;
  addresses: string[];
  filesChanged: string[];
  aiFixes: ShowcasePrAiFix[];
  readinessScore: number;
  findingCount: number;
  reportUrl: string;
  lockfileWarning?: string;
  findingsSections: ShowcasePrDomainSection[];
}

/** What's actually safe to send to an unauthenticated client — see toPublicShowcasePr. */
export type PublicShowcasePr = Omit<ShowcasePr, "owner" | "prUrl" | "reportUrl">;

/**
 * Strips the fields that carry the demo repo owner's real GitHub username
 * (owner itself, plus prUrl/reportUrl — both github.com/theslopstopper.com
 * URLs with "jarsh921" baked into the path) before this ever reaches
 * /api/showcase-pr's JSON response. The component only ever linked to
 * SHOWCASE_REPORT_PATH, never pr.reportUrl, so nothing here was actually
 * used client-side — it was just present in a payload anyone can curl.
 */
export function toPublicShowcasePr(pr: ShowcasePr): PublicShowcasePr {
  const { owner: _owner, prUrl: _prUrl, reportUrl: _reportUrl, ...rest } = pr;
  return rest;
}

interface ParsedBody {
  addresses: string[];
  filesChanged: string[];
  aiFixes: ShowcasePrAiFix[];
  readinessScore: number;
  findingCount: number;
  reportUrl: string;
  lockfileWarning?: string;
  findingsSections: ShowcasePrDomainSection[];
}

/**
 * Parses the collapsed <details> block's per-domain findings checklist —
 * matches buildFullFindingsSection's own line format exactly:
 * "- ✅|⬜ 🔴|🟡|🟢 title[ — detail][ — [nudge text](url)]" under a
 * "**Domain**" heading line.
 */
function parseFindingsDetails(detailsContent: string): ShowcasePrDomainSection[] {
  const sections: ShowcasePrDomainSection[] = [];
  let current: ShowcasePrDomainSection | undefined;

  for (const rawLine of detailsContent.split("\n")) {
    const line = rawLine.trim();

    const domainMatch = line.match(/^\*\*(.+)\*\*$/);
    if (domainMatch) {
      current = { domain: domainMatch[1], items: [] };
      sections.push(current);
      continue;
    }

    const itemMatch = line.match(/^- (✅|⬜) (🔴|🟡|🟢) (.+)$/u);
    if (itemMatch && current) {
      const [, statusEmoji, severityEmoji, rest] = itemMatch;
      const parts = rest.split(" — ");
      const title = parts[0];
      let detail: string | undefined;
      let nudge: { text: string; url: string } | undefined;
      for (const part of parts.slice(1)) {
        const linkMatch = part.match(/^\[(.+)\]\((.+)\)$/);
        if (linkMatch) {
          nudge = { text: linkMatch[1], url: linkMatch[2] };
        } else {
          detail = part;
        }
      }
      current.items.push({ resolved: statusEmoji === "✅", severityEmoji, title, detail, nudge });
    }
  }

  return sections;
}

/**
 * Pure, network-free parser for computeFixPR.ts's own PR body format —
 * this is OUR generated markdown, not arbitrary third-party content, so a
 * few targeted regexes (matching that generator exactly) are more robust
 * here than pulling in a full markdown parser. Returns undefined for
 * anything that doesn't look like one of our fix-PR bodies, or is missing
 * a field this page treats as required (readinessScore/findingCount/
 * reportUrl only ever come from buildFullFindingsSection, which only runs
 * when the scan had at least one finding — true for every real fix PR, but
 * not guaranteed for a hand-crafted or edited body).
 */
export function parseShowcasePrBody(body: string): ParsedBody | undefined {
  const addressesMatch = body.match(/Addresses:\n((?:- .+\n?)+)/);
  if (!addressesMatch) return undefined;
  const addresses = addressesMatch[1]
    .trim()
    .split("\n")
    .map((line) => line.replace(/^- /, "").trim());

  const filesChangedMatch = body.match(/Files changed: (.+)/);
  const filesChanged = filesChangedMatch ? (filesChangedMatch[1].match(/`([^`]+)`/g)?.map((s) => s.slice(1, -1)) ?? []) : [];

  const lockfileMatch = body.match(/^(⚠️.+)$/m);
  const lockfileWarning = lockfileMatch ? lockfileMatch[1].trim() : undefined;

  const aiMatch = body.match(/\*\*AI-generated fixes \(\d+\)[^*]*\*\*\n((?:- .+\n?)+)/);
  const aiFixes: ShowcasePrAiFix[] = aiMatch
    ? aiMatch[1]
        .trim()
        .split("\n")
        .map((line) => line.match(/^- `([^`]+)` — (.+)$/))
        .filter((m): m is RegExpMatchArray => m !== null)
        .map((m) => ({ files: m[1], summary: m[2] }))
    : [];

  const scanMatch = body.match(/Full scan results — (\d+)% readiness, (\d+) finding/);
  const reportMatch = body.match(/\[View the full report\]\((https?:\/\/[^\s)]+)\)/);
  if (!scanMatch || !reportMatch) return undefined;

  const detailsMatch = body.match(/<details>([\s\S]*?)<\/details>/);
  const findingsSections = detailsMatch ? parseFindingsDetails(detailsMatch[1]) : [];

  return {
    addresses,
    filesChanged,
    aiFixes,
    readinessScore: Number(scanMatch[1]),
    findingCount: Number(scanMatch[2]),
    reportUrl: reportMatch[1],
    lockfileWarning,
    findingsSections,
  };
}

interface GitHubPullSummary {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  created_at: string;
  user: { login: string; avatar_url: string } | null;
}

/**
 * Unauthenticated on purpose — SHOWCASE_REPO is public, and Next.js's fetch
 * cache (revalidate below) means only one real request per window ever
 * reaches GitHub regardless of site traffic, well inside the unauthenticated
 * 60/hour rate limit. Never throws — a landing page falling back to the
 * static example is always better than a broken hero section.
 */
export async function fetchShowcasePr(): Promise<ShowcasePr | undefined> {
  try {
    const res = await fetch(`https://api.github.com/repos/${SHOWCASE_OWNER}/${SHOWCASE_REPO}/pulls?state=all&sort=created&direction=desc&per_page=10`, {
      headers: { Accept: "application/vnd.github+json" },
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      logWarn("lib/showcasePr", `GitHub pulls list returned ${res.status}`);
      return undefined;
    }

    const pulls = (await res.json()) as GitHubPullSummary[];
    const latest = pulls.find((pr) => pr.user?.login?.toLowerCase() === "stopslop-scanner[bot]");
    if (!latest?.body || !latest.user) return undefined;

    const parsed = parseShowcasePrBody(latest.body);
    if (!parsed) return undefined;

    return {
      owner: SHOWCASE_OWNER,
      repo: SHOWCASE_REPO,
      prNumber: latest.number,
      prUrl: latest.html_url,
      title: latest.title,
      avatarUrl: latest.user.avatar_url,
      createdAt: latest.created_at,
      ...parsed,
    };
  } catch (err) {
    logWarn("lib/showcasePr", "failed to fetch showcase PR", err);
    return undefined;
  }
}
