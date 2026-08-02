import { readFile as fsReadFile } from "node:fs/promises";
import { join } from "node:path";
import { globby } from "globby";
import type { RepoHandle } from "@readiness/core";
import { parseLockfileResolvedVersions } from "./lockfile.js";
import { parsePythonRequirements } from "./pythonManifest.js";
import { parseMavenDependencies } from "./mavenManifest.js";

const HARD_EXCLUDES = [
  "!**/node_modules/**",
  "!**/.git/**",
  "!**/target/**", // Maven build output — can contain thousands of files incl. shaded pom.xml copies
  "!**/venv/**",
  "!**/.venv/**",
  "!**/env/**",
  "!**/__pycache__/**",
  "!**/*.egg-info/**",
];

export async function readRepo(rootDir: string): Promise<RepoHandle> {
  const packageJsonRaw = await safeRead(join(rootDir, "package.json"));
  const packageJson = packageJsonRaw ? safeJsonParse(packageJsonRaw) : {};

  const lockfileRaw = await safeRead(join(rootDir, "package-lock.json"));
  const resolvedDependencyVersions = lockfileRaw
    ? parseLockfileResolvedVersions(lockfileRaw)
    : fallbackVersionsFromPackageJson(packageJson);

  const pythonRequirements = await parsePythonRequirements(rootDir);
  const {
    dependencies: mavenDependencies,
    coverage: mavenResolutionCoverage,
    allCoordinates: mavenAllCoordinates,
  } = await parseMavenDependencies(rootDir);

  return {
    rootDir,
    packageJson,
    resolvedDependencyVersions,
    pythonRequirements,
    mavenDependencies,
    mavenResolutionCoverage,
    mavenAllCoordinates,
    async readFile(path: string) {
      return safeRead(join(rootDir, path));
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return globby([...patterns, ...HARD_EXCLUDES], {
        cwd: rootDir,
        gitignore: true,
        dot: true,
      });
    },
  };
}

function fallbackVersionsFromPackageJson(packageJson: Record<string, unknown>): Map<string, string> {
  // No lockfile: fall back to package.json ranges. Findings derived from
  // these should be marked lower-confidence by the calling check, since a
  // range like "^4.17.15" is not the actually-installed version.
  const versions = new Map<string, string>();
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object") {
      for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
        if (typeof range === "string") {
          versions.set(name, range.replace(/^[\^~>=<]+/, ""));
        }
      }
    }
  }
  return versions;
}

async function safeRead(path: string): Promise<string | undefined> {
  try {
    return await fsReadFile(path, "utf-8");
  } catch {
    return undefined;
  }
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
