import type { RepoReader } from "@readiness/core";

/**
 * There's no fixed convention for a traditional Node server's entry point
 * the way Next.js's app/error.tsx is fixed — package.json's "main" field is
 * the closest thing to an authoritative answer when present; these
 * filenames are the common fallback when it isn't (missing, or points at a
 * built/dist path that doesn't exist pre-build).
 */
export const SERVER_ENTRY_CANDIDATES = ["server.js", "app.js", "index.js", "src/server.js", "src/app.js", "src/index.js"];

export async function findServerEntryFileViaRepo(repo: RepoReader): Promise<string | undefined> {
  const packageJsonRaw = await repo.readFile("package.json");
  if (packageJsonRaw !== undefined) {
    const mainField = readMainField(packageJsonRaw);
    if (mainField && (await repo.readFile(mainField)) !== undefined) return mainField;
  }
  for (const candidate of SERVER_ENTRY_CANDIDATES) {
    if ((await repo.readFile(candidate)) !== undefined) return candidate;
  }
  return undefined;
}

function readMainField(packageJsonRaw: string): string | undefined {
  try {
    const pkg = JSON.parse(packageJsonRaw) as { main?: unknown };
    return typeof pkg.main === "string" ? pkg.main : undefined;
  } catch {
    return undefined;
  }
}
