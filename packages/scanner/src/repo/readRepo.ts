import type { RepoHandle } from "@readiness/core";
import { createLocalRepoReader } from "./localRepoReader.js";
import { buildRepoHandleFromReader } from "./buildRepoHandle.js";

export async function readRepo(rootDir: string): Promise<RepoHandle> {
  const reader = createLocalRepoReader(rootDir);
  return buildRepoHandleFromReader(reader, rootDir);
}
