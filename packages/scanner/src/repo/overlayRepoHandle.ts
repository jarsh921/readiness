import type { RepoHandle } from "@readiness/core";

/**
 * Wraps a RepoHandle with an in-memory file overlay — used for the fallback
 * manual coverage-report upload, when a user's zip didn't already contain
 * one at its conventional path. Only `readFile` is overridden; `glob()` is
 * left untouched so overlay files stay invisible to glob-based enumeration,
 * matching how hard-excluded conventional report paths already behave.
 */
export function withOverlayFiles(repo: RepoHandle, overlay: Record<string, string>): RepoHandle {
  return {
    ...repo,
    async readFile(path: string) {
      if (path in overlay) return overlay[path];
      return repo.readFile(path);
    },
  };
}
