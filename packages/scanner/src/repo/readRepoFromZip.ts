import { posix } from "node:path";
import { unzipSync } from "fflate";
import micromatch from "micromatch";
const { isMatch } = micromatch;
import type { RepoHandle, RepoReader } from "@readiness/core";
import { HARD_EXCLUDE_PATTERNS } from "./hardExcludes.js";
import { buildRepoHandleFromReader } from "./buildRepoHandle.js";

/** Thrown when the whole upload is rejected outright — too large to have honestly reached this route. Individual bad entries are skipped instead (see `warnings`), not fatal. */
export class ZipRejectedError extends Error {}

// Vercel's Serverless Functions / Next.js Route Handlers have a hard,
// non-configurable 4.5MB request body limit — anything bigger than this
// couldn't have reached the route honestly anyway. 4MB leaves headroom for
// multipart overhead plus the url/intake fields sharing the same request.
const MAX_COMPRESSED_BYTES = 4 * 1024 * 1024;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_ENTRIES = 5000;

// Conventional coverage-report filenames — allowed past HARD_EXCLUDE_PATTERNS even
// though they normally sit under excluded coverage/**|target/** paths, so a zip that
// already contains one (e.g. the user ran tests with coverage before zipping) is
// automatically usable without a separate manual re-upload of the same file.
const COVERAGE_REPORT_BASENAMES = new Set(["coverage-summary.json", "coverage-final.json", "coverage.json", "jacoco.xml"]);

export interface ReadRepoFromZipResult {
  repo: RepoHandle;
  warnings: string[];
}

/**
 * Builds a RepoHandle from an uploaded zip, entirely in memory — no real
 * disk writes, ever. Content is only ever read as text for static parsing,
 * never executed, never persisted beyond the request, matching the same
 * no-code-execution boundary apps/hosted already enforces by never
 * importing applyFixes/@readiness/agent.
 */
export async function readRepoFromZip(zipBuffer: Buffer | Uint8Array, sourceName = "uploaded.zip"): Promise<ReadRepoFromZipResult> {
  if (zipBuffer.byteLength > MAX_COMPRESSED_BYTES) {
    throw new ZipRejectedError(
      `Zip file is too large (${(zipBuffer.byteLength / 1024 / 1024).toFixed(1)}MB) — must be under ${MAX_COMPRESSED_BYTES / 1024 / 1024}MB.`,
    );
  }

  let acceptedCount = 0;
  let totalUncompressed = 0;
  const skipCounts = { excluded: 0, oversizedEntry: 0, overTotalBudget: 0, overEntryCount: 0, unsafePath: 0 };

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(zipBuffer instanceof Uint8Array ? zipBuffer : new Uint8Array(zipBuffer), {
      filter(file) {
        if (file.name.endsWith("/")) return false; // directory marker, no content

        const normalized = normalizeEntryPath(file.name);
        if (normalized === undefined) {
          skipCounts.unsafePath++;
          return false;
        }
        const isAllowlistedReport = COVERAGE_REPORT_BASENAMES.has(posix.basename(normalized));
        if (!isAllowlistedReport && isMatch(normalized, HARD_EXCLUDE_PATTERNS)) {
          skipCounts.excluded++;
          return false;
        }
        if (file.originalSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
          skipCounts.oversizedEntry++;
          return false;
        }
        if (acceptedCount >= MAX_ENTRIES) {
          skipCounts.overEntryCount++;
          return false;
        }
        if (totalUncompressed + file.originalSize > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          skipCounts.overTotalBudget++;
          return false;
        }

        acceptedCount++;
        totalUncompressed += file.originalSize;
        return true;
      },
    });
  } catch (err) {
    throw new ZipRejectedError(err instanceof Error ? `Couldn't read that zip file: ${err.message}` : "Couldn't read that zip file.");
  }

  // Re-derive normalized paths post-extraction — filter() can only decide
  // inclusion, not rename the key fflate stores the result under.
  const normalizedEntries = Object.entries(unzipped)
    .map(([rawName, bytes]) => [normalizeEntryPath(rawName), bytes] as const)
    .filter((entry): entry is [string, Uint8Array] => entry[0] !== undefined);

  const stripPrefix = findCommonTopLevelPrefix(normalizedEntries.map(([name]) => name));
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const files = new Map<string, string>();
  for (const [name, bytes] of normalizedEntries) {
    const relPath = stripPrefix ? name.slice(stripPrefix.length + 1) : name;
    files.set(relPath, decoder.decode(bytes));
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

  const repo = await buildRepoHandleFromReader(reader, sourceName);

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

/** Rejects (returns undefined) anything that would resolve outside the zip root — `../` traversal or an absolute path. Entries only ever become Map keys, never real fs paths, so this is defense in depth, not the only thing preventing zip-slip. */
function normalizeEntryPath(rawName: string): string | undefined {
  const slash = rawName.replace(/\\/g, "/");
  const normalized = posix.normalize(slash);
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) return undefined;
  return normalized;
}

/** If every path shares one common first segment, return it — handles both a GitHub-style "repo-name/..." zip and a user just zipping their project folder directly. */
function findCommonTopLevelPrefix(paths: string[]): string | undefined {
  if (paths.length === 0) return undefined;
  const firstSegments = paths.map((p) => p.split("/")[0]);
  const allNested = paths.every((p) => p.includes("/"));
  const allSame = firstSegments.every((s) => s === firstSegments[0]);
  return allNested && allSame && firstSegments[0] ? firstSegments[0] : undefined;
}
