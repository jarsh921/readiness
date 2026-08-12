import type { ScoredFinding, SkippedCheck } from "@readiness/core";

export interface ScanResponse {
  readinessScore: number;
  findings: ScoredFinding[];
  skipped: SkippedCheck[];
  repoWarnings?: string[];
  /**
   * Finding IDs the user has reviewed and dismissed (not relevant /
   * confirmed / no change needed) — readinessScore above is the score AT
   * SCAN TIME and is deliberately never mutated; the displayed score is
   * recomputed client-side excluding these. For a GitHub-repo scan, this
   * also round-trips through the server (lib/dismissedFindings.ts) so the
   * dismissal outlives this one browser's history and reaches the
   * webhook-triggered scan and AI-fix flow too — /api/scan seeds this array
   * from the server's own record on every fresh scan of a connected repo,
   * and toggling a finding also calls api/github/findings/dismiss (see
   * page.tsx's handleToggleDismiss). A zip/URL scan has no durable identity
   * to persist against, so it stays exactly as before: browser-local only.
   */
  dismissedFindingIds?: string[];
}

export interface HistoryEntry {
  id: string;
  timestamp: number;
  target: string;
  response: ScanResponse;
  /**
   * The connected GitHub repo this scan targeted, when it had one —
   * separate from `target` (a fuzzy joined display string that can also
   * include a URL and/or a filename) so a per-entry "Open PR with fixes"
   * button has a reliable "owner/repo" to act on without re-parsing it.
   * Undefined for a URL-only or zip-upload scan with no repo involved.
   */
  githubRepo?: string;
}

const STORAGE_KEY = "readiness.hosted.scanHistory";
const MAX_ENTRIES = 20;

// Client-side only, by design — no server-side database for a
// single-user-per-browser hosted experience. The URL itself is the natural
// history key here (unlike a future GitHub-repo mode, which will need
// owner/repo@sha to avoid collisions across commits of the same repo).
export function loadHistory(): HistoryEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveHistoryEntry(target: string, response: ScanResponse, githubRepo?: string): HistoryEntry[] {
  const entry: HistoryEntry = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, timestamp: Date.now(), target, response, githubRepo };
  const next = [entry, ...loadHistory()].slice(0, MAX_ENTRIES);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage full or unavailable (private browsing, etc.) — history is a
    // convenience, not load-bearing, so just drop it silently
  }
  return next;
}

/** Replaces one entry's response in place (e.g. after toggling a finding's dismissed state) — unlike saveHistoryEntry, never creates a new entry or changes ordering. */
export function updateHistoryEntryResponse(id: string, response: ScanResponse): HistoryEntry[] {
  const next = loadHistory().map((entry) => (entry.id === id ? { ...entry, response } : entry));
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage full or unavailable (private browsing, etc.) — history is a
    // convenience, not load-bearing, so just drop it silently
  }
  return next;
}

export function clearHistory(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
