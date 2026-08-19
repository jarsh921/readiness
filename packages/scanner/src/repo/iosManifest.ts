import type { RepoReader } from "@readiness/core";

export interface IosParseResult {
  /** SPM only — see the RepoHandle.iosDependencies doc comment for why CocoaPods pods can never appear here */
  dependencies: Map<string, string>;
  hasLockfile: boolean;
  coverage: { resolved: number; total: number };
  allCoordinates: Set<string>;
}

// Podfile.lock's PODS: section, CocoaPods' own YAML-ish lockfile format —
// top-level entries are 2-space-indented "- PodName (version)" (or
// "- PodName (version):" when the pod has subspec children listed below
// it, at 4+ space indent). The 4+ space nested lines are deliberately not
// parsed here: they're dependency-constraint declarations ("depends on X
// (= version)"), not new packages — every real subspec also gets its own
// top-level 2-space entry elsewhere in the same PODS: list, so nothing is
// lost by only reading the top level.
const POD_LOCK_ENTRY = /^ {2}- ([A-Za-z0-9_+.\/-]+) \([^()]+\):?$/;

/**
 * Parses CocoaPods' Podfile.lock and Swift Package Manager's
 * Package.resolved (both the older v1 "object.pins"/repositoryURL shape
 * and the current v2 "pins"/location shape). Pod names go into
 * allCoordinates only — never dependencies — since OSV.dev has no
 * CocoaPods ecosystem to check them against (confirmed live: querying it
 * returns "invalid ecosystem"). SPM pins DO go into dependencies, keyed by
 * OSV's "SwiftURL" ecosystem package-name format: the pin's git source URL
 * with scheme/ssh-prefix/.git stripped (e.g.
 * "github.com/Alamofire/Alamofire") — confirmed live against a real
 * known-vulnerable package (apple/swift-nio, GHSA-7fj7-39wj-c64f) before
 * relying on this format.
 */
export async function parseIosDependencies(reader: RepoReader): Promise<IosParseResult> {
  const dependencies = new Map<string, string>();
  const allCoordinates = new Set<string>();
  let hasLockfile = false;
  let resolved = 0;
  let total = 0;

  const podfileLockFiles = await reader.glob(["**/Podfile.lock"]);
  for (const relPath of podfileLockFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    hasLockfile = true;
    for (const name of parsePodfileLock(content)) {
      allCoordinates.add(name);
    }
  }

  const packageResolvedFiles = await reader.glob(["**/Package.resolved"]);
  for (const relPath of packageResolvedFiles) {
    const content = await reader.readFile(relPath);
    if (!content) continue;
    hasLockfile = true;
    for (const pin of parsePackageResolved(content)) {
      allCoordinates.add(pin.id);
      total++;
      if (pin.version !== undefined) {
        resolved++;
        if (!dependencies.has(pin.id)) dependencies.set(pin.id, pin.version);
      }
    }
  }

  return { dependencies, hasLockfile, coverage: { resolved, total }, allCoordinates };
}

function parsePodfileLock(content: string): string[] {
  const out: string[] = [];
  let inPods = false;

  for (const line of content.split("\n")) {
    if (/^PODS:\s*$/.test(line)) {
      inPods = true;
      continue;
    }
    if (!inPods) continue;

    if (line.length > 0 && !/^\s/.test(line)) {
      inPods = false; // reached the next top-level section (DEPENDENCIES:, SPEC REPOS:, ...)
      continue;
    }

    const match = POD_LOCK_ENTRY.exec(line);
    if (match) out.push(match[1]);
  }

  return out;
}

interface RawPin {
  id: string;
  version?: string;
}

function parsePackageResolved(content: string): RawPin[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }

  const root = parsed as Record<string, unknown>;
  const legacyRoot = root.object as Record<string, unknown> | undefined;
  const pinsRaw = Array.isArray(root.pins) ? root.pins : Array.isArray(legacyRoot?.pins) ? legacyRoot.pins : undefined;
  if (!Array.isArray(pinsRaw)) return [];

  const out: RawPin[] = [];
  for (const pin of pinsRaw as Array<Record<string, unknown>>) {
    // "location" (v2) or "repositoryURL" (v1, pre-Xcode 13)
    const location = typeof pin.location === "string" ? pin.location : typeof pin.repositoryURL === "string" ? pin.repositoryURL : undefined;
    if (!location) continue;

    const id = swiftUrlId(location);
    if (!id) continue;

    const state = pin.state as Record<string, unknown> | undefined;
    const version = typeof state?.version === "string" ? state.version : undefined;
    out.push({ id, version });
  }

  return out;
}

/** "https://github.com/Alamofire/Alamofire.git" / "git@github.com:Alamofire/Alamofire.git" -> "github.com/Alamofire/Alamofire" */
function swiftUrlId(location: string): string | undefined {
  let s = location.trim();
  if (!s) return undefined;
  s = s.replace(/^git@([^:]+):/, "$1/");
  s = s.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "");
  s = s.replace(/\.git$/i, "");
  s = s.replace(/\/+$/, "");
  return s || undefined;
}
