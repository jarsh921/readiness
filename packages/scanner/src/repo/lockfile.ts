/**
 * Parses package-lock.json to get RESOLVED dependency versions (direct +
 * transitive), not just the version ranges in package.json. Real vulnerable
 * code is often in a transitive dependency, so the CVE check needs this.
 */
export function parseLockfileResolvedVersions(lockfileJson: string): Map<string, string> {
  const resolved = new Map<string, string>();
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
      if (typeof version === "string" && !resolved.has(name)) {
        resolved.set(name, version);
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

function collectV1Dependencies(deps: Record<string, unknown>, out: Map<string, string>): void {
  for (const [name, meta] of Object.entries(deps)) {
    const record = meta as Record<string, unknown> | undefined;
    const version = record?.version;
    if (typeof version === "string" && !out.has(name)) {
      out.set(name, version);
    }
    const nested = record?.dependencies;
    if (nested && typeof nested === "object") {
      collectV1Dependencies(nested as Record<string, unknown>, out);
    }
  }
}
