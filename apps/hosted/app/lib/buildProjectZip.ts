import { zipSync } from "fflate";
import { HARD_EXCLUDE_DIR_NAMES } from "@readiness/core";

export interface BuildProjectZipResult {
  file: File;
  includedCount: number;
  skippedCount: number;
}

/** Matches a single path segment against the shared hard-exclude directory names, plus the one suffix-based pattern (Python .egg-info dirs) that doesn't fit a plain-name set. */
function isExcludedSegment(segment: string): boolean {
  return HARD_EXCLUDE_DIR_NAMES.has(segment) || segment.endsWith(".egg-info");
}

function isExcludedPath(relativePath: string): boolean {
  return relativePath.split("/").some(isExcludedSegment);
}

/**
 * Takes the FileList from a <input type="file" webkitdirectory> selection,
 * strips the shared hard-exclude directories (node_modules, .git, dist,
 * .next, etc. — the same list the server already applies when reading an
 * uploaded zip) before ever reading file contents, then zips what's left
 * entirely in the browser. Lets someone pick their project folder directly
 * instead of having to manually delete node_modules and zip it themselves —
 * which is exactly the workflow that turns a 469MB folder into a zip too
 * small to fail the 4MB upload cap.
 */
export async function buildProjectZip(fileList: FileList): Promise<BuildProjectZipResult> {
  const included: Array<{ path: string; file: File }> = [];
  let skippedCount = 0;

  for (const file of Array.from(fileList)) {
    const relativePath = file.webkitRelativePath || file.name;
    if (isExcludedPath(relativePath)) {
      skippedCount++;
      continue;
    }
    included.push({ path: relativePath, file });
  }

  const entries = await Promise.all(
    included.map(async ({ path, file }) => [path, new Uint8Array(await file.arrayBuffer())] as const),
  );
  const zippable = Object.fromEntries(entries);

  const zipped = zipSync(zippable, { level: 6 });
  const blob = new Blob([zipped], { type: "application/zip" });
  const zipFile = new File([blob], "project.zip", { type: "application/zip" });

  return { file: zipFile, includedCount: included.length, skippedCount };
}
