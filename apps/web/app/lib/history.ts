import type { ScoredFinding, SkippedCheck, UncoveredProject } from "@readiness/core";
import type { FixResult } from "@readiness/scanner";
import type { FlowResult } from "@readiness/agent";

export interface ScanResponse {
  readinessScore: number;
  findings: ScoredFinding[];
  skipped: SkippedCheck[];
  uncoveredProjects: UncoveredProject[];
  fixResults?: FixResult[];
  agentFlowResults?: FlowResult[];
  agentTestSkippedReason?: string;
}

export interface HistoryEntry {
  id: string;
  timestamp: number;
  target: string;
  response: ScanResponse;
}

const STORAGE_KEY = "readiness.scanHistory";
const MAX_ENTRIES = 20;

// Client-side only, by design — this is a local dev tool with no backend
// database. localStorage is plenty for "what did I find last time."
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

export function clearHistory(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
