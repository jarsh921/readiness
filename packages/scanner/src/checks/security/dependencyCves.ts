import type { Check, CheckInput, Finding, Severity } from "@readiness/core";
import { queryOsvForDependencies, type OsvVulnerability } from "../../osv/client.js";

const SEVERITY_MAP: Record<OsvVulnerability["severity"], Severity> = {
  CRITICAL: 5,
  HIGH: 4,
  MODERATE: 3,
  LOW: 2,
  UNKNOWN: 3,
};

export const dependencyCvesCheck: Check = {
  id: "security.dependency-cves",
  domain: "security",
  title: "Dependencies with known vulnerabilities",
  description: "Queries the public OSV.dev API against resolved dependency versions from the lockfile.",
  requires: ["repo"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];

    const hasLockfile = (await input.repo.readFile("package-lock.json")) !== undefined;
    const confidence = hasLockfile ? 0.9 : 0.5;

    const results = await queryOsvForDependencies(input.repo.resolvedDependencyVersions);
    if (results.length === 0) return [];

    return results.map((result): Finding => {
      const worst = result.vulnerabilities.reduce<Severity>(
        (max, v) => (SEVERITY_MAP[v.severity] > max ? SEVERITY_MAP[v.severity] : max),
        1,
      );
      const ids = result.vulnerabilities.map((v) => v.id).join(", ");

      return {
        id: `security.dependency-cves:${result.packageName}@${result.version}`,
        checkId: "security.dependency-cves",
        domain: "security",
        title: `${result.packageName}@${result.version} has known vulnerabilities`,
        detail: hasLockfile
          ? `OSV.dev lists: ${ids}.`
          : `OSV.dev lists: ${ids}. No package-lock.json found — this is checked against the package.json version range, not the exact resolved version, so confidence is lower.`,
        severity: worst,
        confidence,
        applicability: 1,
        remediationTier: "red",
        remediation: {
          summary: `Upgrade ${result.packageName} to a patched version.`,
          fixAvailable: false,
          guidance: `Check ${result.packageName}'s changelog for a patched release addressing ${ids}, and confirm the upgrade doesn't break existing usage before bumping.`,
        },
        locator: { file: "package.json" },
      };
    });
  },
};
