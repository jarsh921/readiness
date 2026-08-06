import type { RepoHandle } from "@readiness/core";

/**
 * Aggregates dependency names across every package.json in the repo, not
 * just the root one. A monorepo's real app-level dependencies (Next,
 * Prisma, a UI framework, an e2e test runner, ...) live in a nested
 * package.json — without this, every dependency-gated check reads as
 * "absent" for a monorepo zip: a false negative, not just a misfiring file
 * search. Single source of truth so every check that gates on a dependency
 * name stays consistent instead of each keeping its own root-only copy.
 */
export async function allDependencyNames(repo: RepoHandle): Promise<Set<string>> {
  const names = new Set<string>();
  addDependencyNames(names, repo.packageJson);

  const nestedPackageJsonPaths = await repo.glob(["**/package.json"]);
  for (const path of nestedPackageJsonPaths) {
    const raw = await repo.readFile(path);
    if (!raw) continue;
    try {
      addDependencyNames(names, JSON.parse(raw));
    } catch {
      // ignore malformed nested package.json — this is a best-effort signal, not a hard requirement
    }
  }

  return names;
}

function addDependencyNames(names: Set<string>, packageJson: Record<string, unknown>): void {
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object") {
      for (const name of Object.keys(deps as Record<string, unknown>)) names.add(name);
    }
  }
}
