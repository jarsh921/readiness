import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Ecosystem } from "@readiness/core";

/**
 * Cheap, bounded existence checks — NOT the deeper glob used for actual
 * dependency parsing. Python is deliberately requirements*.txt-only (not
 * pyproject.toml): detecting the ecosystem without being able to parse its
 * deps would make the CVE check silently read as "scanned, clean" when it
 * actually resolved zero dependencies.
 */
export async function detectEcosystems(repoRoot: string): Promise<Ecosystem[]> {
  const ecosystems: Ecosystem[] = [];

  const rootEntries = await safeReaddir(repoRoot);
  const rootEntrySet = new Set(rootEntries);

  if (rootEntrySet.has("package.json")) ecosystems.push("npm");
  if (rootEntries.some((e) => /^requirements.*\.txt$/i.test(e))) ecosystems.push("pip");

  if (rootEntrySet.has("pom.xml")) {
    ecosystems.push("maven");
  } else {
    // Root + one level down only — bounded, no recursion.
    for (const entry of rootEntries) {
      const entryPath = join(repoRoot, entry);
      if (!(await isDirectory(entryPath))) continue;
      const childEntries = await safeReaddir(entryPath);
      if (childEntries.includes("pom.xml")) {
        ecosystems.push("maven");
        break;
      }
    }
  }

  return ecosystems;
}

async function safeReaddir(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath);
  } catch {
    return [];
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
