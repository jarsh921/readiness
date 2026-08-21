import type { Check, CheckInput, Finding, RepoHandle, Severity } from "@readiness/core";
import { queryOsvForDependencies, type OsvEcosystem, type OsvVulnerability } from "../../osv/client.js";

const SEVERITY_MAP: Record<OsvVulnerability["severity"], Severity> = {
  CRITICAL: 10,
  HIGH: 8,
  MODERATE: 6,
  LOW: 4,
  UNKNOWN: 6,
};

export const dependencyCvesCheck: Check = {
  id: "security.dependency-cves",
  domain: "security",
  title: "dependencies with known vulnerabilities",
  description:
    "Queries the public OSV.dev API against resolved dependency versions (npm lockfile, Python requirements pins, Maven pom.xml, NuGet PackageReference/Directory.Packages.props, Cargo.lock/Cargo.toml, Gradle build.gradle(.kts)/version catalog, or Swift Package Manager's Package.resolved — CocoaPods pods can't be checked at all, OSV.dev has no CocoaPods ecosystem).",
  requires: ["repo"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const findings: Finding[] = [];

    if (repo.resolvedDependencyVersions.size > 0) {
      const pairs: Array<[string, string]> = [];
      const resolvedPaths = new Map<string, string>();
      for (const [name, versions] of repo.resolvedDependencyVersions) {
        for (const entry of versions) {
          pairs.push([name, entry.version]);
          if (entry.path) resolvedPaths.set(`${name}@${entry.version}`, entry.path);
        }
      }
      // A path is only ever set when a version came from actually parsing a
      // real lockfile (buildRepoHandle's fallbackVersionsFromPackageJson
      // never sets one) — every entry gets one or none consistently within
      // a single scan, so any entry having a path is an accurate proxy for
      // "resolved from a real lockfile" without re-reading a local
      // package-lock.json directly. That direct re-read used to miss a
      // workspace-root lockfile entirely (--repo pointed at a monorepo
      // member with no lockfile of its own) even after buildRepoHandle
      // started walking up to find one — the resolved versions were
      // already correct, but this check still claimed "no lockfile found,
      // confidence is lower" regardless. Found live dogfooding against
      // this scanner's own monorepo (apps/hosted).
      const hasLockfile = resolvedPaths.size > 0;
      findings.push(
        ...(await findingsFor(pairs, "npm", {
          confidence: hasLockfile ? 0.9 : 0.5,
          locatorFile: "package.json",
          lowConfidenceNote: hasLockfile
            ? undefined
            : "No package-lock.json found — checked against the package.json version range, not the exact resolved version, so confidence is lower.",
          resolvedPaths,
        })),
      );
    }

    if (repo.pythonRequirements.size > 0) {
      findings.push(
        ...(await findingsFor(repo.pythonRequirements, "PyPI", {
          confidence: 0.9,
          locatorFile: "requirements.txt",
        })),
      );
    }

    if (repo.mavenDependencies.size > 0) {
      findings.push(
        ...(await findingsFor(repo.mavenDependencies, "Maven", {
          confidence: 0.85,
          locatorFile: "pom.xml",
        })),
      );
      findings.push(...mavenCoverageNote(repo));
    }

    if (repo.nugetDependencies.size > 0) {
      findings.push(
        ...(await findingsFor(repo.nugetDependencies, "NuGet", {
          confidence: 0.85,
          locatorFile: "*.csproj",
        })),
      );
      findings.push(...nugetCoverageNote(repo));
    }

    if (repo.cargoDependencies.size > 0) {
      findings.push(
        ...(await findingsFor(repo.cargoDependencies, "crates.io", {
          confidence: repo.cargoHasLockfile ? 0.9 : 0.5,
          locatorFile: "Cargo.toml",
          lowConfidenceNote: repo.cargoHasLockfile
            ? undefined
            : "No Cargo.lock found — only explicitly `=`-pinned dependencies in Cargo.toml were checked, not resolved ranges, so confidence is lower.",
        })),
      );
      findings.push(...cargoCoverageNote(repo));
    }

    if (repo.gradleDependencies.size > 0) {
      findings.push(
        ...(await findingsFor(repo.gradleDependencies, "Maven", {
          confidence: repo.gradleHasLockfile ? 0.9 : 0.6,
          locatorFile: "build.gradle.kts",
          lowConfidenceNote: repo.gradleHasLockfile
            ? undefined
            : "No gradle.lockfile found — resolved from inline versions and gradle/libs.versions.toml catalog references, not a real dependency-resolution run, so confidence is lower.",
        })),
      );
      findings.push(...gradleCoverageNote(repo));
    }

    if (repo.iosDependencies.size > 0) {
      findings.push(
        ...(await findingsFor(repo.iosDependencies, "SwiftURL", {
          confidence: 0.85,
          locatorFile: "Package.resolved",
        })),
      );
    }
    findings.push(...iosCoverageNote(repo));

    return findings;
  },
};

async function findingsFor(
  versions: Iterable<[string, string]>,
  ecosystem: OsvEcosystem,
  opts: { confidence: number; locatorFile: string; lowConfidenceNote?: string; resolvedPaths?: Map<string, string> },
): Promise<Finding[]> {
  const results = await queryOsvForDependencies(versions, ecosystem);

  return results.map((result): Finding => {
    const worst = result.vulnerabilities.reduce<Severity>(
      (max, v) => (SEVERITY_MAP[v.severity] > max ? SEVERITY_MAP[v.severity] : max),
      1,
    );
    // fixedVersion (when OSV's own range data pins one down) is folded
    // into the id list itself, not a separate field, so it automatically
    // reaches both `detail` and `guidance` below — both a human reading
    // the PR and the LLM fix prompt (findingDetail/findingGuidance) get
    // the real patched version instead of the model having to guess one
    // from training-data recall, which — found live — it will sometimes
    // do with a fabricated but plausible-sounding number rather than
    // admitting it doesn't know.
    const ids = result.vulnerabilities.map((v) => (v.fixedVersion ? `${v.id} (patched in ${v.fixedVersion})` : v.id)).join(", ");

    // When this exact version came from a specific node_modules path (a
    // transitive/nested copy distinct from what package.json declares at
    // the top level), say so directly — otherwise a fix (human or LLM) has
    // to search the whole lockfile to find which dependency pins this
    // version, and a real lockfile is often too large to hand an LLM in
    // full (see llmFixClient.ts's MAX_TOOL_READ_CHARS).
    const path = opts.resolvedPaths?.get(`${result.packageName}@${result.version}`);
    const pathNote = path ? ` Resolved via \`${path}\` — this may be a transitive/nested copy, not the top-level declared range.` : "";

    return {
      id: `security.dependency-cves:${ecosystem}:${result.packageName}@${result.version}`,
      checkId: "security.dependency-cves",
      domain: "security",
      title: `${result.packageName}@${result.version} has known vulnerabilities`,
      detail: opts.lowConfidenceNote
        ? `OSV.dev lists: ${ids}. ${opts.lowConfidenceNote}`
        : `OSV.dev lists: ${ids}.${pathNote}`,
      severity: worst,
      confidence: opts.confidence,
      applicability: 1,
      remediationTier: "red",
      remediation: {
        summary: `Upgrades ${result.packageName} to a patched version.`,
        fixAvailable: false,
        guidance: `Check ${result.packageName}'s changelog for a patched release addressing ${ids}, and confirm the upgrade doesn't break existing usage before bumping.${
          path
            ? ` If ${result.packageName} isn't a direct dependency in package.json, add an "overrides" entry (npm) forcing it to a safe version instead of trying to edit a range that isn't there.`
            : ""
        }`,
      },
      locator: { file: opts.locatorFile },
    };
  });
}

function mavenCoverageNote(repo: RepoHandle): Finding[] {
  const coverage = repo.mavenResolutionCoverage;
  if (!coverage || coverage.total === 0 || coverage.resolved >= coverage.total) return [];

  return [
    {
      id: "security.dependency-cves:maven-coverage-note",
      checkId: "security.dependency-cves",
      domain: "security",
      title: "Maven dependency scan has partial coverage",
      detail: `Resolved ${coverage.resolved} of ${coverage.total} declared Maven dependencies to a literal version. Versions managed by a parent POM or an imported BOM (common with spring-boot-starter-parent) aren't visible to this scan without running Maven itself, so those dependencies weren't checked against OSV.`,
      severity: 2,
      confidence: 1,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "For full coverage, run a dedicated Java dependency scanner (e.g. OWASP Dependency-Check) that resolves the full Maven dependency tree.",
        fixAvailable: false,
      },
      locator: { file: "pom.xml" },
    },
  ];
}

function nugetCoverageNote(repo: RepoHandle): Finding[] {
  const coverage = repo.nugetResolutionCoverage;
  if (!coverage || coverage.total === 0 || coverage.resolved >= coverage.total) return [];

  return [
    {
      id: "security.dependency-cves:nuget-coverage-note",
      checkId: "security.dependency-cves",
      domain: "security",
      title: "NuGet dependency scan has partial coverage",
      detail: `Resolved ${coverage.resolved} of ${coverage.total} declared PackageReferences to a literal version. A version that isn't set directly and isn't in a Directory.Packages.props (e.g. one implied by an SDK/floating range) isn't visible to this scan without running \`dotnet restore\` itself, so those dependencies weren't checked against OSV.`,
      severity: 2,
      confidence: 1,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "For full coverage, run `dotnet list package --vulnerable` (built into the .NET SDK) locally or in CI.",
        fixAvailable: false,
      },
      locator: { file: "*.csproj" },
    },
  ];
}

function cargoCoverageNote(repo: RepoHandle): Finding[] {
  const coverage = repo.cargoResolutionCoverage;
  if (!coverage || coverage.total === 0 || coverage.resolved >= coverage.total) return [];

  return [
    {
      id: "security.dependency-cves:cargo-coverage-note",
      checkId: "security.dependency-cves",
      domain: "security",
      title: "Cargo dependency scan has partial coverage",
      detail: `Resolved ${coverage.resolved} of ${coverage.total} directly-declared Cargo dependencies to a literal version. Without a Cargo.lock, only explicitly \`=\`-pinned dependencies are visible to this scan — everything else is a range this scan can't safely query OSV against, so those weren't checked.`,
      severity: 2,
      confidence: 1,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "For full coverage, commit a Cargo.lock and/or run `cargo audit` locally or in CI.",
        fixAvailable: false,
      },
      locator: { file: "Cargo.toml" },
    },
  ];
}

function gradleCoverageNote(repo: RepoHandle): Finding[] {
  const coverage = repo.gradleResolutionCoverage;
  if (!coverage || coverage.total === 0 || coverage.resolved >= coverage.total) return [];

  return [
    {
      id: "security.dependency-cves:gradle-coverage-note",
      checkId: "security.dependency-cves",
      domain: "security",
      title: "Gradle dependency scan has partial coverage",
      detail: `Resolved ${coverage.resolved} of ${coverage.total} directly-declared Gradle dependencies to a literal version. A version set via Kotlin/Groovy string interpolation, an \`ext {}\` property, or a version-catalog reference this scan couldn't resolve isn't visible without running Gradle itself, so those weren't checked against OSV.`,
      severity: 2,
      confidence: 1,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "For full coverage, run a dedicated dependency-vulnerability scanner (e.g. the OWASP Dependency-Check Gradle plugin, or `gradle dependencies --write-locks` to commit a gradle.lockfile) in CI.",
        fixAvailable: false,
      },
      locator: { file: "build.gradle.kts" },
    },
  ];
}

function iosCoverageNote(repo: RepoHandle): Finding[] {
  const total = repo.iosAllCoordinates.size;
  const resolved = repo.iosDependencies.size;
  if (total === 0 || resolved >= total) return [];

  return [
    {
      id: "security.dependency-cves:ios-coverage-note",
      checkId: "security.dependency-cves",
      domain: "security",
      title: "iOS dependency scan has partial coverage",
      detail: `Checked ${resolved} of ${total} iOS dependencies against OSV.dev. CocoaPods pods (Podfile.lock) can't be checked at all — OSV.dev has no CocoaPods ecosystem to query them against. A Swift Package Manager dependency (Package.resolved) pinned to a branch/revision instead of a version tag also isn't checkable, since there's no version to query.`,
      severity: 2,
      confidence: 1,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "For CocoaPods dependencies, use a dedicated third-party vulnerability scanner — OSV.dev itself has no CocoaPods coverage to fall back on.",
        fixAvailable: false,
      },
    },
  ];
}
