import { posix } from "node:path";
import { gunzipSync } from "fflate";
import { parseTar } from "nanotar";
import micromatch from "micromatch";
const { isMatch } = micromatch;
import { HARD_EXCLUDE_PATTERNS, type RepoHandle, type RepoReader } from "@readiness/core";
import { buildRepoHandleFromReader } from "./buildRepoHandle.js";

/** Thrown when the whole fetch/extract is rejected outright — a real GitHub error, or too large to have honestly been fetched. Individual bad entries are skipped instead (see `warnings`), not fatal. */
export class GitHubRepoFetchError extends Error {}

// GitHub doesn't publish a fixed tarball size cap — a large monorepo's
// tarball can be hundreds of MB. This server enforces its own budget rather
// than assuming one, same posture as readRepoFromZip.ts's MAX_COMPRESSED_BYTES
// (which is driven by Vercel's request-body limit — not applicable here,
// since this is an outbound fetch from GitHub, not an inbound upload, so the
// cap is a deliberate choice, not an external constraint). Raised from an
// initial 20MB after a real 37.7MB production frontend repo got rejected
// outright — the decompressed-total (MAX_TOTAL_UNCOMPRESSED_BYTES) and
// per-entry-count (MAX_ENTRIES) budgets below are the actual backstop
// against a runaway-large repo either way: both skip individual oversized
// files with a warning rather than rejecting the whole repo, so this cap
// only needs to bound the initial fetch/decompress step, not total memory.
const MAX_COMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_ENTRIES = 5000;

export interface ReadRepoFromGitHubResult {
  repo: RepoHandle;
  warnings: string[];
}

/**
 * Builds a RepoHandle from a GitHub repo, fetched as a tarball using an
 * already-minted installation access token — entirely in memory, no real
 * disk writes, ever. Same no-code-execution boundary as readRepoFromZip.ts:
 * content is only ever read as text for static parsing, never executed.
 *
 * Uses the tarball endpoint (one request) rather than the Git Trees+Blobs
 * API (one request per file) — the latter would hit REST rate limits on any
 * repo with more than a handful of files.
 */
export async function readRepoFromGitHub(installationToken: string, owner: string, repoName: string, ref?: string): Promise<ReadRepoFromGitHubResult> {
  const tarballUrl = `https://api.github.com/repos/${owner}/${repoName}/tarball${ref ? `/${encodeURIComponent(ref)}` : ""}`;

  let response: Response;
  try {
    response = await fetch(tarballUrl, {
      headers: {
        Authorization: `Bearer ${installationToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
  } catch (err) {
    throw new GitHubRepoFetchError(err instanceof Error ? `Couldn't reach GitHub to fetch ${owner}/${repoName}: ${err.message}` : `Couldn't reach GitHub to fetch ${owner}/${repoName}.`);
  }

  if (!response.ok) {
    throw new GitHubRepoFetchError(`Couldn't download ${owner}/${repoName} from GitHub (status ${response.status}).`);
  }

  const compressed = new Uint8Array(await response.arrayBuffer());
  if (compressed.byteLength > MAX_COMPRESSED_BYTES) {
    throw new GitHubRepoFetchError(
      `${owner}/${repoName}'s tarball is too large (${(compressed.byteLength / 1024 / 1024).toFixed(1)}MB compressed) — must be under ${MAX_COMPRESSED_BYTES / 1024 / 1024}MB.`,
    );
  }

  let decompressed: Uint8Array;
  try {
    decompressed = gunzipSync(compressed);
  } catch (err) {
    throw new GitHubRepoFetchError(
      err instanceof Error ? `Couldn't decompress ${owner}/${repoName}'s tarball: ${err.message}` : `Couldn't decompress ${owner}/${repoName}'s tarball.`,
    );
  }

  let acceptedCount = 0;
  let totalUncompressed = 0;
  const skipCounts = { excluded: 0, oversizedEntry: 0, overTotalBudget: 0, overEntryCount: 0, unsafePath: 0 };

  const entries = parseTar(decompressed, {
    filter(file) {
      if (file.type !== "file") return false; // directories, symlinks, etc. — no content to read

      const normalized = normalizeEntryPath(file.name);
      if (normalized === undefined) {
        skipCounts.unsafePath++;
        return false;
      }
      if (isMatch(normalized, HARD_EXCLUDE_PATTERNS)) {
        skipCounts.excluded++;
        return false;
      }
      if (file.size > MAX_ENTRY_UNCOMPRESSED_BYTES) {
        skipCounts.oversizedEntry++;
        return false;
      }
      if (acceptedCount >= MAX_ENTRIES) {
        skipCounts.overEntryCount++;
        return false;
      }
      if (totalUncompressed + file.size > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        skipCounts.overTotalBudget++;
        return false;
      }

      acceptedCount++;
      totalUncompressed += file.size;
      return true;
    },
  });

  // GitHub's tarballs always wrap everything in one "{owner}-{repo}-{sha}/"
  // top-level directory — strip it, same as readRepoFromZip.ts does for a
  // GitHub-style download zip.
  const normalizedNames = entries.map((entry) => normalizeEntryPath(entry.name)).filter((name): name is string => name !== undefined);
  const stripPrefix = findCommonTopLevelPrefix(normalizedNames);

  const files = new Map<string, string>();
  for (const entry of entries) {
    const normalized = normalizeEntryPath(entry.name);
    if (normalized === undefined) continue; // already counted in skipCounts.unsafePath above
    if (stripPrefix) {
      // An entry that doesn't actually start with the detected prefix is an
      // outlier (a pax/long-filename tar artifact, observed live against a
      // real repo) rather than real content under the repo root — drop it
      // rather than risk slicing a wrong substring into `files` under a
      // corrupted path. Findings (and, in turn, PR fixes) built from a
      // corrupted path would silently target a file that doesn't really
      // exist in the repo instead of the real one.
      if (!normalized.startsWith(`${stripPrefix}/`)) continue;
      files.set(normalized.slice(stripPrefix.length + 1), entry.text);
    } else {
      files.set(normalized, entry.text);
    }
  }

  const reader: RepoReader = {
    async readFile(path: string) {
      return files.get(path);
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return [...files.keys()].filter((path) => isMatch(path, patterns, { dot: true }));
    },
  };

  const repo = await buildRepoHandleFromReader(reader, `${owner}/${repoName}`);

  const warnings: string[] = [];
  if (skipCounts.excluded > 0) warnings.push(`skipped ${skipCounts.excluded} file(s) matching excluded paths (node_modules, build output, etc.)`);
  if (skipCounts.oversizedEntry > 0)
    warnings.push(`skipped ${skipCounts.oversizedEntry} file(s) over the ${MAX_ENTRY_UNCOMPRESSED_BYTES / 1024 / 1024}MB per-file limit`);
  if (skipCounts.overTotalBudget > 0)
    warnings.push(`skipped ${skipCounts.overTotalBudget} file(s) after reaching the ${MAX_TOTAL_UNCOMPRESSED_BYTES / 1024 / 1024}MB total size budget`);
  if (skipCounts.overEntryCount > 0) warnings.push(`skipped ${skipCounts.overEntryCount} file(s) after reaching the ${MAX_ENTRIES}-file limit`);
  if (skipCounts.unsafePath > 0) warnings.push(`skipped ${skipCounts.unsafePath} file(s) with unsafe/traversal paths`);

  return { repo, warnings };
}

/**
 * Rejects (returns undefined) anything that would resolve outside the
 * tarball root — `../` traversal or an absolute path ("tar slip"). Entries
 * only ever become Map keys, never real fs paths, so this is defense in
 * depth, same posture as readRepoFromZip.ts's normalizeEntryPath — though
 * this one is genuinely harder to exercise end-to-end in a test: nanotar's
 * own createTar/createTarGzip normalizes ".." segments out of entry names
 * at write time (confirmed directly — asking it to write
 * "prefix/../../etc/passwd" produces a tar entry literally named
 * "etc/passwd", not a raw ".."-containing name), unlike the zip library
 * used elsewhere in this codebase, so a genuinely malicious raw
 * ".."-containing entry can't be produced through nanotar's own writer.
 * Kept anyway since tarballs here still arrive over the network from a
 * fetch() response this code doesn't otherwise validate byte-for-byte.
 */
function normalizeEntryPath(rawName: string): string | undefined {
  const slash = rawName.replace(/\\/g, "/");
  const normalized = posix.normalize(slash);
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) return undefined;
  return normalized;
}

/**
 * Returns the top-level segment shared by the overwhelming majority of
 * nested paths — a real GitHub tarball wraps everything in one
 * "{owner}-{repo}-{sha}/" directory, but a small number of outlier entries
 * (pax extended-header continuation entries for long filenames, etc.) can
 * slip through nanotar's parse with a different or absent prefix. The
 * previous version required 100% consensus, which let a single such
 * outlier silently disable prefix-stripping for the ENTIRE tree — observed
 * live against a real repo, where every path (and therefore every
 * finding's locator, and every fix's target path) ended up carrying the
 * full tarball prefix instead of a real repo-relative path.
 */
function findCommonTopLevelPrefix(paths: string[]): string | undefined {
  const nested = paths.filter((p) => p.includes("/"));
  if (nested.length === 0) return undefined;

  const counts = new Map<string, number>();
  for (const p of nested) {
    const segment = p.split("/")[0];
    counts.set(segment, (counts.get(segment) ?? 0) + 1);
  }

  let bestSegment: string | undefined;
  let bestCount = 0;
  for (const [segment, count] of counts) {
    if (count > bestCount) {
      bestSegment = segment;
      bestCount = count;
    }
  }

  // Require near-total consensus, not just a plurality — a real single-root
  // tarball's wrapping directory should be shared by essentially every
  // entry; anything less means this isn't safely strippable.
  return bestSegment !== undefined && bestCount / nested.length >= 0.9 ? bestSegment : undefined;
}
