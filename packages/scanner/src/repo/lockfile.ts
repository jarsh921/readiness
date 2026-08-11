import type { ResolvedDependencyVersion } from "@readiness/core";

/**
 * Parses package-lock.json to get RESOLVED dependency versions (direct +
 * transitive), not just the version ranges in package.json. Real vulnerable
 * code is often in a transitive dependency, so the CVE check needs this.
 *
 * Keeps EVERY distinct version found for a package name, not just one —
 * npm's nested-dependency resolution can legitimately install a package at
 * multiple versions simultaneously (e.g. a top-level "sharp": "^0.35.3"
 * alongside "next"'s own nested "node_modules/next/node_modules/sharp" at
 * an older, vulnerable version). Collapsing to a single "first wins" version
 * per name previously meant which copy got checked against OSV depended on
 * arbitrary lockfile key order — silently missing real vulnerable nested
 * copies whenever the safe top-level copy happened to sort first.
 */
export function parseLockfileResolvedVersions(lockfileJson: string): Map<string, ResolvedDependencyVersion[]> {
  const resolved = new Map<string, ResolvedDependencyVersion[]>();
  let parsed: unknown;

  try {
    parsed = JSON.parse(lockfileJson);
  } catch {
    return resolved;
  }

  if (typeof parsed !== "object" || parsed === null) return resolved;
  const lock = parsed as Record<string, unknown>;

  // npm lockfileVersion 2/3: `packages` maps "node_modules/<name>" -> { version }
  const packages = lock.packages;
  if (packages && typeof packages === "object") {
    for (const [pkgPath, meta] of Object.entries(packages as Record<string, unknown>)) {
      if (pkgPath === "" || !pkgPath.includes("node_modules/")) continue;
      const name = pkgPath.slice(pkgPath.lastIndexOf("node_modules/") + "node_modules/".length);
      if (!name || name.includes("node_modules/")) continue; // skip nested-path duplicates, keep top-level lookup simple
      const version = (meta as Record<string, unknown> | undefined)?.version;
      if (typeof version === "string") {
        addResolvedVersion(resolved, name, version, pkgPath);
      }
    }
    if (resolved.size > 0) return resolved;
  }

  // lockfileVersion 1 fallback: `dependencies` maps name -> { version }
  const deps = lock.dependencies;
  if (deps && typeof deps === "object") {
    collectV1Dependencies(deps as Record<string, unknown>, resolved);
  }

  return resolved;
}

function addResolvedVersion(resolved: Map<string, ResolvedDependencyVersion[]>, name: string, version: string, path: string): void {
  const existing = resolved.get(name);
  if (!existing) {
    resolved.set(name, [{ version, path }]);
    return;
  }
  if (!existing.some((entry) => entry.version === version)) {
    existing.push({ version, path });
  }
}

function collectV1Dependencies(deps: Record<string, unknown>, out: Map<string, ResolvedDependencyVersion[]>, pathPrefix = ""): void {
  for (const [name, meta] of Object.entries(deps)) {
    const record = meta as Record<string, unknown> | undefined;
    const version = record?.version;
    const path = `${pathPrefix}node_modules/${name}`;
    if (typeof version === "string") {
      addResolvedVersion(out, name, version, path);
    }
    const nested = record?.dependencies;
    if (nested && typeof nested === "object") {
      collectV1Dependencies(nested as Record<string, unknown>, out, `${path}/`);
    }
  }
}
