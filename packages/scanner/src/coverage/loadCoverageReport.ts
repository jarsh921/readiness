import type { Ecosystem, RepoReader } from "@readiness/core";
import { parseIstanbulSummary, parseIstanbulFinal } from "./parseIstanbulCoverage.js";
import { parseCoveragePy } from "./parseCoveragePy.js";
import { parseJacoco } from "./parseJacoco.js";
import type { CoverageReport, CoveragePerFile } from "./types.js";

/** Tries the conventional coverage-report path(s) for each detected ecosystem. Returns [] when nothing is found — never throws, never nags. */
export async function loadCoverageReports(repo: RepoReader, detectedEcosystems: Ecosystem[]): Promise<CoverageReport[]> {
  const reports: CoverageReport[] = [];

  if (detectedEcosystems.includes("npm")) {
    const report = await loadNpmCoverage(repo);
    if (report) reports.push(report);
  }

  if (detectedEcosystems.includes("pip")) {
    const report = await loadPipCoverage(repo);
    if (report) reports.push(report);
  }

  if (detectedEcosystems.includes("maven")) {
    const report = await loadMavenCoverage(repo);
    if (report) reports.push(report);
  }

  return reports;
}

async function loadNpmCoverage(repo: RepoReader): Promise<CoverageReport | undefined> {
  const summaryPath = "coverage/coverage-summary.json";
  const summaryRaw = await repo.readFile(summaryPath);
  if (summaryRaw) {
    const parsed = parseIstanbulSummary(summaryRaw, summaryPath);
    if (parsed) return parsed;
  }

  // json-summary isn't Jest/Vitest's zero-config default — coverage-final.json is far more likely to exist.
  const finalPath = "coverage/coverage-final.json";
  const finalRaw = await repo.readFile(finalPath);
  if (finalRaw) {
    return parseIstanbulFinal(finalRaw, finalPath);
  }

  return undefined;
}

async function loadPipCoverage(repo: RepoReader): Promise<CoverageReport | undefined> {
  const path = "coverage.json";
  const raw = await repo.readFile(path);
  return raw ? parseCoveragePy(raw, path) : undefined;
}

async function loadMavenCoverage(repo: RepoReader): Promise<CoverageReport | undefined> {
  const pomFiles = await repo.glob(["**/pom.xml"]);

  const perFile: CoveragePerFile[] = [];
  const sources: string[] = [];

  for (const pomPath of pomFiles) {
    const moduleDir = dirname(pomPath);
    const jacocoPath = moduleDir === "." ? "target/site/jacoco/jacoco.xml" : `${moduleDir}/target/site/jacoco/jacoco.xml`;

    const raw = await repo.readFile(jacocoPath);
    if (!raw) continue;

    const parsed = parseJacoco(raw, jacocoPath);
    if (!parsed) continue;

    perFile.push(...parsed.perFile);
    sources.push(jacocoPath);
  }

  if (perFile.length === 0) return undefined;

  return { ecosystem: "maven", source: sources.join(", "), perFile };
}

function dirname(relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? "." : normalized.slice(0, idx);
}
