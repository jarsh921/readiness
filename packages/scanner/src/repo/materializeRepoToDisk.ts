import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RepoReader } from "@readiness/core";

/**
 * Writes every file an in-memory RepoHandle/RepoReader knows about to a real
 * directory on disk. Needed for anything that has to actually install
 * dependencies and run a test suite for real — an in-memory file map (what
 * the PR-flow normally works against) can't do that on its own, only real
 * npm/pip/mvn tooling operating on a real directory can.
 *
 * Text-only, same limitation the RepoReader abstraction already has
 * end-to-end (readRepoFromGitHub.ts only ever reads tarball entries as
 * text) — not a new gap introduced here.
 */
export async function materializeRepoToDisk(repo: RepoReader, targetDir: string): Promise<{ fileCount: number }> {
  const paths = await repo.glob(["**/*"]);
  let fileCount = 0;

  for (const path of paths) {
    const content = await repo.readFile(path);
    if (content === undefined) continue; // glob() and readFile() disagreeing shouldn't happen, but readFile is the source of truth

    const fullPath = join(targetDir, path);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf-8");
    fileCount++;
  }

  return { fileCount };
}
