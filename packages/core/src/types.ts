export type Severity = 1 | 2 | 3 | 4 | 5;
export type Domain = "security" | "reliability" | "observability" | "functional";
export type RemediationTier = "green" | "yellow" | "red";

export interface Finding {
  /** stable per-instance id: `${checkId}:${locatorHash}` */
  id: string;
  checkId: string;
  domain: Domain;
  title: string;
  /** human-readable explanation of what was found */
  detail: string;
  /** borrowed-authority severity anchor (CVSS/OWASP/WCAG/12-factor), 1-5 */
  severity: Severity;
  /** 0-1, detection certainty */
  confidence: number;
  /** 0-1; 0 filters the finding out of the ranked list entirely */
  applicability: number;
  /** 0-1+, default 1 in phase 1; phase-2 empirical base-rate multiplier */
  failureLikelihood?: number;
  remediationTier: RemediationTier;
  remediation: {
    summary: string;
    /** true only if an actual fn exists in scanner/src/fix for this check */
    fixAvailable: boolean;
    /** yellow: the shown fix/diff/prompt text; red: explanation + recommendation */
    guidance?: string;
  };
  locator?: {
    file?: string;
    line?: number;
    url?: string;
    selector?: string;
  };
  /**
   * Raw matched snippet. MUST be redacted for secret-type findings
   * (first 4 / last 4 chars only) — never echo a full secret value here.
   */
  evidence?: string;
}

export interface ScoredFinding extends Finding {
  score: number;
  effort: number;
  riskReductionPerEffort: number;
}

export interface IntakeAnswers {
  description?: string;
  usage: "public" | "private" | "unknown";
  monthOneScale: "<100" | "hundreds" | "thousands+" | "unknown";
  sensitiveData: boolean | "unknown";
  uptimeMonitoringConfigured: boolean | "unknown";
  /** "default-conservative" when --yes was used to skip interactive prompts */
  source: "interactive" | "default-conservative";
}

export interface PassiveSignals {
  detectedFramework?: "next" | "unknown";
  hasSupabaseClient?: boolean;
  hasFirebaseClient?: boolean;
  hasStripeDep?: boolean;
  hasSentryDep?: boolean;
}

export interface ScanContext {
  target: {
    repoPath?: string;
    url?: string;
  };
  intake: IntakeAnswers;
  passiveSignals: PassiveSignals;
  flags: {
    fix: boolean;
    dryRun: boolean;
    yes: boolean;
    format: "table" | "json";
    sort: "risk" | "severity";
  };
}

export interface CrawlResult {
  pages: Array<{ url: string; status: number }>;
  brokenLinks: Array<{ fromUrl: string; toUrl: string; status: number }>;
  forms: Array<{
    pageUrl: string;
    selector: string;
    hasNoValidate: boolean;
    fields: Array<{ type: string; hasRequired: boolean; hasPattern: boolean }>;
  }>;
}

export interface RepoHandle {
  rootDir: string;
  readFile(path: string): Promise<string | undefined>;
  glob(pattern: string | string[]): Promise<string[]>;
  packageJson: Record<string, unknown>;
  /** parsed from package-lock.json when present; name -> resolved version */
  resolvedDependencyVersions: Map<string, string>;
}

export interface LiveHandle {
  baseUrl: string;
  fetchPage(path: string, init?: RequestInit): Promise<{ status: number; headers: Headers; body: string }>;
  /** pre-computed once per scan, shared across all live+crawl checks */
  crawlResult: CrawlResult;
}

export interface CheckInput {
  ctx: ScanContext;
  repo?: RepoHandle;
  live?: LiveHandle;
}

export interface Check {
  /** e.g. "security.missing-headers" */
  id: string;
  domain: Domain;
  title: string;
  description: string;
  /** scanner skips + emits an explicit "skipped, target not provided" note if unmet */
  requires: Array<"repo" | "live">;
  run(input: CheckInput): Promise<Finding[]>;
}

export interface SkippedCheck {
  checkId: string;
  title: string;
  reason: string;
}

export interface ScanResult {
  findings: Finding[];
  skipped: SkippedCheck[];
  intake: IntakeAnswers;
  passiveSignals: PassiveSignals;
}
