import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Resolving a dependency tree against the real npm registry over the
// network — generous but bounded so one slow/broken registry lookup can't
// hang an auto-fix PR indefinitely.
const NPM_TIMEOUT_MS = 45_000;

export interface RegenerateLockfileResult {
  /** The regenerated package-lock.json content — only set on success. */
  packageLockContent?: string;
  /** Human-readable reason regeneration didn't happen — only set on failure. */
  error?: string;
}

/**
 * Re-resolves package-lock.json against a NEW package.json (e.g. after an
 * auto-fix bumped a version or added an "overrides" entry), using the
 * existing lockfile as a starting point so the diff stays minimal — same
 * as what `npm install` would do locally. `--package-lock-only` resolves
 * the tree and rewrites the lock file without installing node_modules, so
 * this stays fast and light even for a large dependency tree.
 *
 * Without this, an auto-fix PR that edits package.json's dependency ranges
 * or overrides ships a lockfile that no longer matches — `npm ci` (used by
 * most CI and by Vercel's build) then hard-fails with EUSAGE, breaking the
 * PR's checks and preview deploy. Found live: a real fix PR did exactly
 * this and broke both.
 *
 * Runs `npm` as a subprocess — never throws; any failure (npm not on PATH,
 * network error, resolution conflict, timeout) comes back as `{error}` so
 * callers can still open the PR with a warning instead of losing the fix
 * entirely.
 */
export async function regenerateLockfile(packageJsonContent: string, packageLockContent: string): Promise<RegenerateLockfileResult> {
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "readiness-lockfile-"));
    await writeFile(join(dir, "package.json"), packageJsonContent, "utf-8");
    await writeFile(join(dir, "package-lock.json"), packageLockContent, "utf-8");

    // Found live: in the hosted app's serverless sandbox, npm's default
    // cache/home (derived from $HOME) isn't writable there — `npm install`
    // failed with a `mkdir` ENOENT that pacote's own error wrapping then
    // reported as a confusing "Invalid response body while trying to fetch
    // <package>", making it look like a registry/network problem when it was
    // actually a cache-write permission problem. Pointing HOME and npm's own
    // cache dir at the tmpdir already created above (writable, and cleaned
    // up in `finally` either way) sidesteps that regardless of what the
    // ambient environment's real $HOME looks like.
    await execFileAsync("npm", ["install", "--package-lock-only", "--no-audit", "--no-fund", "--ignore-scripts"], {
      cwd: dir,
      timeout: NPM_TIMEOUT_MS,
      env: { ...process.env, HOME: dir, npm_config_cache: join(dir, ".npm-cache") },
    });

    const regenerated = await readFile(join(dir, "package-lock.json"), "utf-8");
    return { packageLockContent: regenerated };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { error: message };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
