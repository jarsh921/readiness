import { zipSync } from "fflate";
import { HARD_EXCLUDE_DIR_NAMES } from "@readiness/core";

export interface BuildProjectZipResult {
  file: File;
  includedCount: number;
  /** Meaning differs by path: a pruned *directory* count for the File System Access walker (we never look inside them), a *file* count for the FileList fallback (we only see the flat list after the browser has already enumerated everything). */
  skippedCount: number;
}

export type BuildProjectZipProgress =
  /** File System Access path only — we discover files by walking the tree ourselves, so the total isn't known until scanning finishes. */
  | { phase: "scanning"; foundCount: number }
  /** FileList fallback path only — the browser handed us a flat, already-fully-enumerated list, so total is known immediately. */
  | { phase: "filtering"; completed: number; total: number }
  | { phase: "reading"; completed: number; total: number }
  /** A single synchronous compression call with no incremental signal — a phase marker for an indeterminate UI, not a percentage. */
  | { phase: "zipping"; completed: number; total: number };

/** Matches a single path segment against the shared hard-exclude directory names, plus the one suffix-based pattern (Python .egg-info dirs) that doesn't fit a plain-name set. */
function isExcludedSegment(segment: string): boolean {
  return HARD_EXCLUDE_DIR_NAMES.has(segment) || segment.endsWith(".egg-info");
}

function isExcludedPath(relativePath: string): boolean {
  return relativePath.split("/").some(isExcludedSegment);
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

// ---- FileList fallback (Firefox, Safari — no File System Access API) ----
//
// <input type="file" webkitdirectory> hands us a flat FileList only once the
// browser has *already* walked the entire real directory tree on disk —
// including node_modules — natively, before our "change" handler (and
// therefore any of our own code, including progress callbacks) ever runs.
// That native walk is the actual bottleneck for a large real project and we
// have zero visibility into it; nothing below can show progress during it.
// This only filters/reads/zips whatever the browser already handed us.

// A directory containing node_modules can still have tens of thousands of
// *entries in the FileList itself* even though almost all of them get
// filtered out here — without yielding periodically, that filtering pass is
// one long synchronous loop that blocks the main thread (and therefore all
// rendering) for as long as it takes to finish.
const YIELD_EVERY = 1000;

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function buildProjectZipFromFileList(
  fileList: FileList,
  onProgress?: (progress: BuildProjectZipProgress) => void,
): Promise<BuildProjectZipResult> {
  const allFiles = Array.from(fileList);
  const included: Array<{ path: string; file: File }> = [];
  let skippedCount = 0;

  const filterTotal = allFiles.length;
  onProgress?.({ phase: "filtering", completed: 0, total: filterTotal });

  for (let i = 0; i < allFiles.length; i++) {
    const file = allFiles[i];
    const relativePath = file.webkitRelativePath || file.name;
    if (isExcludedPath(relativePath)) {
      skippedCount++;
    } else {
      included.push({ path: relativePath, file });
    }

    const isLast = i === allFiles.length - 1;
    if ((i + 1) % YIELD_EVERY === 0 || isLast) {
      onProgress?.({ phase: "filtering", completed: i + 1, total: filterTotal });
      await yieldToBrowser();
    }
  }

  const result = await readAndZip(included, onProgress);
  return { ...result, skippedCount };
}

// ---- File System Access API path (Chrome, Edge) ----
//
// We walk the directory ourselves via FileSystemDirectoryHandle, so an
// excluded directory (node_modules, .git, dist, etc.) is never descended
// into at all — its contents are never enumerated in the first place, not
// just filtered out afterward. That's both genuinely faster (no walking
// tens of thousands of irrelevant entries) and lets us report real,
// immediate progress, since we control the traversal instead of waiting on
// an opaque native operation.

interface DiscoveredFile {
  path: string;
  handle: FileSystemFileHandle;
}

async function walkDirectory(
  dirHandle: FileSystemDirectoryHandle,
  currentPath: string,
  discovered: DiscoveredFile[],
  onFileFound: () => void,
): Promise<number> {
  let skippedDirs = 0;
  for await (const [name, handle] of dirHandle.entries()) {
    const entryPath = currentPath ? `${currentPath}/${name}` : name;
    if (handle.kind === "directory") {
      if (isExcludedSegment(name)) {
        skippedDirs++;
        continue;
      }
      skippedDirs += await walkDirectory(handle as FileSystemDirectoryHandle, entryPath, discovered, onFileFound);
    } else if (!isExcludedSegment(name)) {
      discovered.push({ path: entryPath, handle: handle as FileSystemFileHandle });
      onFileFound();
    }
  }
  return skippedDirs;
}

export async function buildProjectZipFromDirectoryHandle(
  dirHandle: FileSystemDirectoryHandle,
  onProgress?: (progress: BuildProjectZipProgress) => void,
): Promise<BuildProjectZipResult> {
  const discovered: DiscoveredFile[] = [];
  let foundCount = 0;
  onProgress?.({ phase: "scanning", foundCount: 0 });

  const skippedDirCount = await walkDirectory(dirHandle, "", discovered, () => {
    foundCount++;
    // Report every file — the walk itself (directory entry enumeration
    // only, no content reads yet) is fast enough that this doesn't need
    // throttling the way per-file read/zip progress might.
    onProgress?.({ phase: "scanning", foundCount });
  });

  const includedWithFiles = await Promise.all(
    discovered.map(async ({ path, handle }) => ({ path, file: await handle.getFile() })),
  );

  const result = await readAndZip(includedWithFiles, onProgress);
  return { ...result, skippedCount: skippedDirCount };
}

// ---- Shared final stage: read file contents, then zip ----

async function readAndZip(
  included: Array<{ path: string; file: File }>,
  onProgress?: (progress: BuildProjectZipProgress) => void,
): Promise<{ file: File; includedCount: number }> {
  const total = included.length;
  let completed = 0;
  onProgress?.({ phase: "reading", completed, total });

  const entries = await Promise.all(
    included.map(async ({ path, file }) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      completed++;
      onProgress?.({ phase: "reading", completed, total });
      return [path, bytes] as const;
    }),
  );
  const zippable = Object.fromEntries(entries);

  onProgress?.({ phase: "zipping", completed: total, total });
  const zipped = zipSync(zippable, { level: 6 });
  const blob = new Blob([zipped], { type: "application/zip" });
  const zipFile = new File([blob], "project.zip", { type: "application/zip" });

  return { file: zipFile, includedCount: total };
}
