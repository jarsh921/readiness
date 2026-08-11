import { describe, it, expect } from "vitest";
import { parseLockfileResolvedVersions } from "./lockfile.js";

describe("parseLockfileResolvedVersions", () => {
  it("resolves a simple top-level dependency (lockfileVersion 2/3 shape)", () => {
    const lockfile = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "acme" },
        "node_modules/sharp": { version: "0.35.3" },
      },
    });

    const resolved = parseLockfileResolvedVersions(lockfile);

    expect(resolved.get("sharp")).toEqual([{ version: "0.35.3", path: "node_modules/sharp" }]);
  });

  it("keeps BOTH copies when a package is resolved at two different versions in the tree — the real sharp/next case found live", () => {
    const lockfile = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "acme" },
        "node_modules/next/node_modules/sharp": { version: "0.34.5" },
        "node_modules/sharp": { version: "0.35.3" },
      },
    });

    const resolved = parseLockfileResolvedVersions(lockfile);

    expect(resolved.get("sharp")).toEqual(
      expect.arrayContaining([
        { version: "0.34.5", path: "node_modules/next/node_modules/sharp" },
        { version: "0.35.3", path: "node_modules/sharp" },
      ]),
    );
    expect(resolved.get("sharp")).toHaveLength(2);
  });

  it("does not silently drop the vulnerable nested copy regardless of key order — the exact bug found live", () => {
    // Deliberately the OPPOSITE key order from the real lockfile (where
    // "next/node_modules/sharp" sorts first alphabetically) — the old
    // "first entry wins" implementation would have kept only the safe
    // top-level version here and silently missed the vulnerable nested one.
    const lockfile = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "acme" },
        "node_modules/sharp": { version: "0.35.3" },
        "node_modules/zzz-parent/node_modules/sharp": { version: "0.34.5" },
      },
    });

    const resolved = parseLockfileResolvedVersions(lockfile);
    const versions = resolved.get("sharp")?.map((v) => v.version).sort();

    expect(versions).toEqual(["0.34.5", "0.35.3"]);
  });

  it("dedupes identical (name, version) pairs seen at multiple paths", () => {
    const lockfile = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "acme" },
        "node_modules/lodash": { version: "4.17.21" },
        "node_modules/some-pkg/node_modules/lodash": { version: "4.17.21" },
      },
    });

    const resolved = parseLockfileResolvedVersions(lockfile);

    expect(resolved.get("lodash")).toHaveLength(1);
  });

  it("falls back to lockfileVersion 1 shape when no `packages` map is present", () => {
    const lockfile = JSON.stringify({
      lockfileVersion: 1,
      dependencies: {
        sharp: { version: "0.35.3" },
        next: {
          version: "16.2.12",
          dependencies: {
            sharp: { version: "0.34.5" },
          },
        },
      },
    });

    const resolved = parseLockfileResolvedVersions(lockfile);
    const versions = resolved.get("sharp")?.map((v) => v.version).sort();

    expect(versions).toEqual(["0.34.5", "0.35.3"]);
  });

  it("returns an empty map for invalid JSON", () => {
    expect(parseLockfileResolvedVersions("not json").size).toBe(0);
  });
});
