import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { RepoReader } from "@readiness/core";
import { parseCargoDependencies } from "./cargoManifest.js";
import { createLocalRepoReader } from "./localRepoReader.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../fixtures/sample-rust");

describe("parseCargoDependencies — real fixture (Cargo.lock present)", () => {
  it("prefers the Cargo.lock-resolved version over the Cargo.toml range for the same crate", async () => {
    const { dependencies } = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("serde")).toBe("1.0.195");
  });

  it("includes a transitive dependency that only appears in Cargo.lock, not directly in any Cargo.toml", async () => {
    const { dependencies } = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("serde_derive")).toBe("1.0.195");
  });

  it("resolves an explicitly =-pinned dependency", async () => {
    const { dependencies } = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("once_cell")).toBe("1.19.0");
  });

  it("excludes a path dependency (workspace member) from dependencies entirely", async () => {
    const { dependencies, allCoordinates } = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.has("helper")).toBe(false);
    expect(allCoordinates.has("helper")).toBe(false);
  });

  it("excludes the workspace members' own Cargo.lock self-entries (no source field)", async () => {
    const { dependencies } = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.has("app")).toBe(false);
  });

  it("reports hasLockfile: true", async () => {
    const { hasLockfile } = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(hasLockfile).toBe(true);
  });

  it("coverage reflects the directly-declared (non-path) crates, all resolved via the lockfile", async () => {
    const { coverage } = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(coverage).toEqual({ resolved: 2, total: 2 }); // serde, once_cell — helper excluded as a path dep
  });

  it("DI refactor parity: a fake in-memory RepoReader over the same fixture content produces identical output to the real local-fs reader", async () => {
    const local = await parseCargoDependencies(createLocalRepoReader(FIXTURE_ROOT));

    const files = ["Cargo.lock", "app/Cargo.toml", "helper/Cargo.toml"];
    const map = new Map<string, string>();
    for (const relPath of files) map.set(relPath, await readFile(join(FIXTURE_ROOT, relPath), "utf-8"));
    const fakeReader: RepoReader = {
      async readFile(path: string) {
        return map.get(path);
      },
      async glob(patterns: string | string[]) {
        const list = Array.isArray(patterns) ? patterns : [patterns];
        if (list.some((p) => p.includes("Cargo.lock"))) return [...map.keys()].filter((p) => p.endsWith("Cargo.lock"));
        return [...map.keys()].filter((p) => p.endsWith("Cargo.toml"));
      },
    };
    const fake = await parseCargoDependencies(fakeReader);

    expect(Object.fromEntries(fake.dependencies)).toEqual(Object.fromEntries(local.dependencies));
    expect([...fake.allCoordinates].sort()).toEqual([...local.allCoordinates].sort());
    expect(fake.coverage).toEqual(local.coverage);
    expect(fake.hasLockfile).toBe(local.hasLockfile);
  });
});

function fakeReaderFromFiles(files: Record<string, string>): RepoReader {
  return {
    async readFile(path: string) {
      return files[path];
    },
    async glob(patterns: string | string[]) {
      const list = Array.isArray(patterns) ? patterns : [patterns];
      const suffix = list[0].includes("Cargo.lock") ? "Cargo.lock" : "Cargo.toml";
      return Object.keys(files).filter((f) => f.endsWith(suffix));
    },
  };
}

describe("parseCargoDependencies — no Cargo.lock (manifest-only fallback)", () => {
  it("does not resolve a bare range specifier without an explicit = prefix", async () => {
    const reader = fakeReaderFromFiles({
      "Cargo.toml": `[package]\nname = "app"\n\n[dependencies]\nserde = "1.0"\n`,
    });
    const { dependencies, coverage } = await parseCargoDependencies(reader);
    expect(dependencies.has("serde")).toBe(false);
    expect(coverage).toEqual({ resolved: 0, total: 1 });
  });

  it("resolves an inline-table explicit =-pinned version", async () => {
    const reader = fakeReaderFromFiles({
      "Cargo.toml": `[package]\nname = "app"\n\n[dependencies]\nonce_cell = { version = "=1.19.0", features = ["std"] }\n`,
    });
    const { dependencies } = await parseCargoDependencies(reader);
    expect(dependencies.get("once_cell")).toBe("1.19.0");
  });

  it("excludes a git dependency", async () => {
    const reader = fakeReaderFromFiles({
      "Cargo.toml": `[package]\nname = "app"\n\n[dependencies]\nsentry = { git = "https://github.com/getsentry/sentry-rust" }\n`,
    });
    const { dependencies, allCoordinates } = await parseCargoDependencies(reader);
    expect(dependencies.has("sentry")).toBe(false);
    expect(allCoordinates.has("sentry")).toBe(false);
  });

  it("does not resolve a workspace = true dependency, but still counts it as seen", async () => {
    const reader = fakeReaderFromFiles({
      "Cargo.toml": `[package]\nname = "app"\n\n[dependencies]\nserde = { workspace = true }\n`,
    });
    const { dependencies, allCoordinates, coverage } = await parseCargoDependencies(reader);
    expect(dependencies.has("serde")).toBe(false);
    expect(allCoordinates.has("serde")).toBe(true);
    expect(coverage).toEqual({ resolved: 0, total: 1 });
  });

  it("parses dev-dependencies and build-dependencies tables too", async () => {
    const reader = fakeReaderFromFiles({
      "Cargo.toml": `[package]\nname = "app"\n\n[dev-dependencies]\ntempfile = "=3.8.1"\n\n[build-dependencies]\ncc = "=1.0.83"\n`,
    });
    const { dependencies } = await parseCargoDependencies(reader);
    expect(dependencies.get("tempfile")).toBe("3.8.1");
    expect(dependencies.get("cc")).toBe("1.0.83");
  });

  it("reports hasLockfile: false", async () => {
    const reader = fakeReaderFromFiles({ "Cargo.toml": `[package]\nname = "app"\n\n[dependencies]\nserde = "1.0"\n` });
    const { hasLockfile } = await parseCargoDependencies(reader);
    expect(hasLockfile).toBe(false);
  });
});
