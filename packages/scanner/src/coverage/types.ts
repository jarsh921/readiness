import type { Ecosystem } from "@readiness/core";

export interface CoveragePerFile {
  /** the path exactly as it appears in the report — often absolute, from whatever machine generated it; never assume it's repo-relative */
  rawPath: string;
  coveredPct: number;
}

export interface CoverageReport {
  ecosystem: Ecosystem;
  /** the conventional file this report was read from, for disclosure in findings */
  source: string;
  perFile: CoveragePerFile[];
}
