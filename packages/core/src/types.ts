export type Severity = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type Domain = "security" | "reliability" | "observability" | "functional" | "accessibility";
export type RemediationTier = "green" | "yellow" | "red";
/** Ecosystems this scanner can actually parse dependencies/checks for */
export type Ecosystem = "npm" | "pip" | "maven" | "dotnet" | "cargo" | "gradle" | "ios";

export interface Finding {
  /** stable per-instance id: `${checkId}:${locatorHash}` */
  id: string;
  checkId: string;
  domain: Domain;
  title: string;
  /** human-readable explanation of what was found */
  detail: string;
  /** borrowed-authority severity anchor (CVSS/OWASP/WCAG/12-factor), 1-10 */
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
    /**
     * Every distinct page this same finding instance was actually seen on,
     * when a check groups occurrences across multiple pages into one
     * finding (e.g. functional.console-errors, accessibility.axe-violations)
     * — `url` above stays the first page for backward-compat single-url
     * display; this is the full deduped list, only set when there's more
     * than one. Lets the UI show every triggering page, not just a sample.
     */
    urls?: string[];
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
  /** which ecosystems were actually detected at the scanned repo root */
  detectedEcosystems: Ecosystem[];
}

export interface ScanContext {
  target: {
    repoPath?: string;
    url?: string;
    /** true whenever a RepoHandle was built at all — local path, zip upload, or (future) GitHub — unlike repoPath, which is only set for the local-filesystem case */
    hasRepo: boolean;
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
  /** Aggregated per rule per page (never one entry per DOM node) — computed inline during the same page visits as pages/forms, via axe-core. */
  accessibilityViolations: Array<{
    pageUrl: string;
    ruleId: string;
    impact: "critical" | "serious" | "moderate" | "minor";
    help: string;
    helpUrl: string;
    nodeCount: number;
  }>;
  /**
   * Captured live via the browser's own console/pageerror events during the
   * same page visits as pages/forms — "console" is an explicit
   * console.error(...) call in page code, "uncaught-exception" is a real
   * unhandled JS error/rejection. Capped per-page during collection so one
   * pathological page can't dominate the list.
   */
  consoleErrors: Array<{
    pageUrl: string;
    message: string;
    source: "console" | "uncaught-exception";
  }>;
}

export interface ResolvedDependencyVersion {
  version: string;
  /**
   * The node_modules path this exact version was resolved at (e.g.
   * "node_modules/next/node_modules/sharp") — set when parsed from a real
   * lockfile, omitted for the no-lockfile package.json-range fallback. Lets
   * a finding point at exactly where a vulnerable nested/transitive copy
   * lives without a reader (human or LLM) having to search a whole lockfile
   * for it.
   */
  path?: string;
}

export interface RepoHandle {
  rootDir: string;
  readFile(path: string): Promise<string | undefined>;
  glob(pattern: string | string[]): Promise<string[]>;
  packageJson: Record<string, unknown>;
  /**
   * parsed from package-lock.json when present; name -> every distinct
   * resolved version found anywhere in the tree (not just one arbitrary
   * copy) — a package can be resolved at multiple versions simultaneously
   * when a transitive dependency pins an older one than the top-level
   * declaration, and any one of those copies being vulnerable is real risk.
   */
  resolvedDependencyVersions: Map<string, ResolvedDependencyVersion[]>;
  /** parsed from requirements*.txt exact `==` pins; package name -> version */
  pythonRequirements: Map<string, string>;
  /** parsed from pom.xml(s), resolved versions only; "groupId:artifactId" -> version */
  mavenDependencies: Map<string, string>;
  /** for Maven: how many declared dependencies had a resolvable literal version vs. total seen */
  mavenResolutionCoverage?: { resolved: number; total: number };
  /** ALL "groupId:artifactId" coordinates seen, resolved or not — for presence checks */
  mavenAllCoordinates: Set<string>;
  /** parsed from *.csproj PackageReference (and Directory.Packages.props for Central Package Management), resolved versions only; NuGet package name -> version */
  nugetDependencies: Map<string, string>;
  /** for NuGet: how many declared PackageReferences had a resolvable literal version vs. total seen */
  nugetResolutionCoverage?: { resolved: number; total: number };
  /** ALL NuGet package names seen (Include= values), resolved or not — for presence checks */
  nugetAllCoordinates: Set<string>;
  /** parsed from Cargo.lock (preferred, fully resolved) or Cargo.toml exact `=X.Y.Z` pins as a fallback; crate name -> version */
  cargoDependencies: Map<string, string>;
  /** true when at least one Cargo.lock was found and used to resolve cargoDependencies — mirrors npm's package-lock.json-presence confidence split. Cargo.lock can live anywhere in a workspace (unlike npm's root-only package-lock.json), so this can't be a cheap single readFile() the way npm's check is; it's precomputed here since the parser already globs for it. */
  cargoHasLockfile: boolean;
  /** for Cargo: how many declared dependencies had a resolvable literal version vs. total seen */
  cargoResolutionCoverage?: { resolved: number; total: number };
  /** ALL crate names seen (Cargo.toml [dependencies]/[dev-dependencies]/[build-dependencies] plus Cargo.lock), resolved or not — for presence checks */
  cargoAllCoordinates: Set<string>;
  /** parsed from build.gradle(.kts) — resolved either from an inline "group:artifact:version" literal or a gradle/libs.versions.toml catalog reference; "group:artifact" -> version */
  gradleDependencies: Map<string, string>;
  /** true when at least one gradle.lockfile was found — Gradle's dependency locking is opt-in and uncommon, so this is false far more often than cargoHasLockfile */
  gradleHasLockfile: boolean;
  /** for Gradle: how many declared dependencies had a resolvable version (inline literal or catalog-resolved) vs. total seen */
  gradleResolutionCoverage?: { resolved: number; total: number };
  /** ALL "group:artifact" coordinates seen across every build.gradle(.kts) in the repo, resolved or not — for presence checks (e.g. Spring Boot detection) */
  gradleAllCoordinates: Set<string>;
  /**
   * Swift Package Manager dependencies ONLY (from Package.resolved) — keyed
   * by OSV's "SwiftURL" ecosystem package-name format (the git source URL
   * with scheme/.git stripped, e.g. "github.com/Alamofire/Alamofire"), not
   * the package's short name. CocoaPods pods (Podfile.lock) are deliberately
   * excluded here: OSV.dev has no CocoaPods ecosystem at all (confirmed
   * live — querying it returns "invalid ecosystem"), so there's no CVE
   * source to resolve a pod name/version against. Pods still show up in
   * iosAllCoordinates for presence checks, just never in this map.
   */
  iosDependencies: Map<string, string>;
  /** true when a Package.resolved or Podfile.lock was found — unlike Cargo/npm, both of these ARE the lockfile (there's no unresolved-manifest-only fallback state for either), so this is really "was any real dependency data found at all" */
  iosHasLockfile: boolean;
  /** for Swift Package Manager: how many resolved pins had a real version (vs. pinned to a branch/revision with no version) */
  iosResolutionCoverage?: { resolved: number; total: number };
  /** ALL dependency identifiers seen — both SPM's SwiftURL-format ids AND CocoaPods pod names (e.g. "Alamofire") — for presence checks like "is Sentry a dependency", where either package manager is a valid signal */
  iosAllCoordinates: Set<string>;
}

/** Minimal contract every repo parser (Python/Maven/ecosystem detection) needs — local-fs, zip-backed, and (future) GitHub-backed readers all implement just this. */
export type RepoReader = Pick<RepoHandle, "readFile" | "glob">;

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
  /** Findings already produced earlier in this same scan run — only populated for checks that need cross-check correlation. Order-dependent on CHECK_REGISTRY position. */
  priorFindings?: Finding[];
}

export interface Check {
  /** e.g. "security.missing-headers" */
  id: string;
  domain: Domain;
  title: string;
  description: string;
  /** scanner skips + emits an explicit "skipped, target not provided" note if unmet */
  requires: Array<"repo" | "live">;
  /**
   * Coarse ecosystem gating: skip (with an accurate reason) unless at least
   * one of these was detected. Orthogonal to `requires` — that's about
   * whether a target was provided, this is about what it turned out to be.
   * Finer framework/library-level gating (e.g. "is this actually Spring")
   * belongs inside `run()`, not here.
   */
  applicableEcosystems?: Ecosystem[];
  run(input: CheckInput): Promise<Finding[]>;
}

export interface SkippedCheck {
  checkId: string;
  title: string;
  reason: string;
}

export interface UncoveredProject {
  /** "." for the scanned target itself; a relative path for a sibling */
  path: string;
  /** e.g. "Python", "Java (Maven)", "Node.js/JS project" */
  ecosystem: string;
  /** true if this IS the --repo path itself (not a sibling directory) */
  isTarget: boolean;
  /** true if this ecosystem has real checks (npm/pip/maven) — just not scanned by THIS run; false = no checks exist for it at all */
  supported: boolean;
}

export interface ScanResult {
  findings: Finding[];
  skipped: SkippedCheck[];
  intake: IntakeAnswers;
  passiveSignals: PassiveSignals;
  /** Other projects (this one or siblings) this scan's checks can't meaningfully cover */
  uncoveredProjects: UncoveredProject[];
}
