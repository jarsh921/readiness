import { readdir, stat } from "node:fs/promises";
import { join, dirname, relative, resolve } from "node:path";
import type { UncoveredProject } from "@readiness/core";

interface EcosystemSignature {
  label: string;
  files: string[];
}

// Checked in order; the scanner's checks are npm/JS-only right now, so
// anything matching one of these has essentially no meaningful coverage
// from this scan, even though a --repo target was provided.
const NON_NPM_ECOSYSTEMS: EcosystemSignature[] = [
  { label: "Python", files: ["requirements.txt", "pyproject.toml", "setup.py", "Pipfile"] },
  { label: "Java (Maven)", files: ["pom.xml"] },
  { label: "Java (Gradle)", files: ["build.gradle", "build.gradle.kts"] },
  { label: "iOS (Swift)", files: ["Podfile", "Package.swift"] },
  { label: "Go", files: ["go.mod"] },
  { label: "Ruby", files: ["Gemfile"] },
  { label: "Rust", files: ["Cargo.toml"] },
  { label: "PHP", files: ["composer.json"] },
];

// Labels that now have real checks (npm/pip/maven/dotnet/cargo/gradle/ios) —
// a sibling with one of these is "not included in THIS run," not
// "unsupported." Keep this in sync with the ecosystems
// dependencyCves/errorMonitoring/etc. actually handle. .NET, Rust, Gradle,
// and iOS coverage is all partial (dependency CVEs, error-monitoring,
// missing-tests, CI presence — Gradle additionally gets the Spring-specific
// exception-handler/CSRF/rate-limit/N+1 pattern checks when a Spring
// dependency is present, same as Maven; iOS's dependency-CVE coverage is
// itself partial — Swift Package Manager only, CocoaPods pods can't be
// checked against OSV at all; no automated Sentry/CI scaffold yet for
// either Gradle or iOS, unlike npm/pip/maven), same as every other
// ecosystem here already has some gaps; this set is about "worth scanning
// at all," not "100% covered."
const SUPPORTED_LABELS = new Set(["Node.js/JS project", "Python", "Java (Maven)", ".NET", "Rust", "Java (Gradle)", "iOS (Swift)"]);

const IGNORED_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  ".next",
  ".idea",
  ".vscode",
  ".github",
  "dist",
  "target",
  "build",
]);

/**
 * Two things get flagged: (1) the scanned target itself, if it doesn't look
 * like a supported project at all (e.g. --repo pointed at a Go service —
 * npm/pip/maven targets are real, supported cases and are NOT flagged here),
 * and (2) sibling directories under the target's parent that look like
 * separate, independently-buildable projects this scan never touched. Both
 * matter for a monorepo like apps/{web,api,extension} — scanning apps/web
 * alone shouldn't produce a report that reads as "the whole app is fine."
 *
 * Sibling scanning only makes sense when the target is a SUBDIRECTORY of a
 * larger project (its parent is part of the same repo). If the target is
 * itself a standalone git repo root, its parent is just whatever folder the
 * user organizes their repos under — scanning "siblings" there would flood
 * results with every unrelated project on disk.
 */
export async function detectUncoveredProjects(repoPath: string): Promise<UncoveredProject[]> {
  const absoluteRepoPath = resolve(repoPath);
  const results: UncoveredProject[] = [];

  const selfEcosystem = await detectEcosystemAt(absoluteRepoPath);
  if (selfEcosystem && !SUPPORTED_LABELS.has(selfEcosystem)) {
    results.push({ path: ".", ecosystem: selfEcosystem, isTarget: true, supported: false });
  }

  if (await isStandaloneRepoRoot(absoluteRepoPath)) {
    return results;
  }

  const parentDir = dirname(absoluteRepoPath);
  let siblings: string[];
  try {
    siblings = await readdir(parentDir);
  } catch {
    return results;
  }

  for (const entry of siblings) {
    if (IGNORED_DIR_NAMES.has(entry) || entry.startsWith(".")) continue;
    const entryPath = join(parentDir, entry);
    if (entryPath === absoluteRepoPath) continue;

    let isDir = false;
    try {
      isDir = (await stat(entryPath)).isDirectory();
    } catch {
      continue;
    }
    if (!isDir) continue;

    const ecosystem = await detectEcosystemAt(entryPath);
    if (ecosystem) {
      results.push({
        path: relative(parentDir, entryPath),
        ecosystem,
        isTarget: false,
        supported: SUPPORTED_LABELS.has(ecosystem),
      });
    }
  }

  return results;
}

async function isStandaloneRepoRoot(dirPath: string): Promise<boolean> {
  try {
    return (await stat(join(dirPath, ".git"))).isDirectory();
  } catch {
    return false;
  }
}

async function detectEcosystemAt(dirPath: string): Promise<string | undefined> {
  let entries: string[];
  try {
    entries = await readdir(dirPath);
  } catch {
    return undefined;
  }
  const entrySet = new Set(entries);

  if (entrySet.has("package.json")) return "Node.js/JS project";

  for (const sig of NON_NPM_ECOSYSTEMS) {
    if (sig.files.some((f) => entrySet.has(f))) return sig.label;
  }

  if (entries.some((e) => e.endsWith(".csproj") || e.endsWith(".sln"))) return ".NET";

  if (entries.some((e) => e.endsWith(".xcodeproj") || e.endsWith(".xcworkspace"))) return "iOS (Swift)";

  if (entrySet.has("manifest.json") && (entrySet.has("background.js") || entrySet.has("popup.html"))) {
    return "Browser extension";
  }

  return undefined;
}
