import { access } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Walks up from `start` looking for a `.git` entry (a directory in a normal
 * checkout, a file in a worktree — access() works for either). Returns
 * undefined if none is found before hitting the filesystem root.
 *
 * Shared by every place that needs to distinguish "the scanned --repo path"
 * from "the real repository root" — a monorepo scan pointed at a member
 * package (e.g. --repo apps/hosted) has these differ, and several
 * git-root-only concerns (where GitHub Actions discovers workflows, where
 * npm/yarn workspaces keep their one lockfile) live at the latter, not the
 * former.
 */
export async function findGitRoot(start: string): Promise<string | undefined> {
  let dir = start;
  for (;;) {
    if (await pathExists(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
