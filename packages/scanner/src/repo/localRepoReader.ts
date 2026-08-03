import { readFile as fsReadFile } from "node:fs/promises";
import { join } from "node:path";
import { globby } from "globby";
import type { RepoReader } from "@readiness/core";
import { HARD_EXCLUDE_GLOBBY_IGNORES } from "./hardExcludes.js";

/** fs/globby-backed RepoReader for a real directory on disk — the CLI/mcp-server/apps/web path. */
export function createLocalRepoReader(rootDir: string): RepoReader {
  return {
    async readFile(path: string) {
      try {
        return await fsReadFile(join(rootDir, path), "utf-8");
      } catch {
        return undefined;
      }
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return globby([...patterns, ...HARD_EXCLUDE_GLOBBY_IGNORES], {
        cwd: rootDir,
        gitignore: true,
        dot: true,
      });
    },
  };
}
