import type { ScoredFinding, SkippedCheck } from "@readiness/core";

export interface ScanResponse {
  readinessScore: number;
  findings: ScoredFinding[];
  skipped: SkippedCheck[];
  repoWarnings?: string[];
  /** Finding IDs the user has reviewed and dismissed (not relevant / confirmed / no change needed) — readinessScore above is the score AT SCAN TIME and is deliberately never mutated; the displayed score is recomputed client-side excluding these. */
  dismissedFindingIds?: string[];
}

export interface HistoryEntry {
  id: string;
  timestamp: number;
  target: string;
  response: ScanResponse;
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

export function saveHistoryEntry(target: string, response: ScanResponse): HistoryEntry[] {
  const entry: HistoryEntry = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, timestamp: Date.now(), target, response };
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
