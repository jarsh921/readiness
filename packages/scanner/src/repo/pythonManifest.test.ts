import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { RepoReader } from "@readiness/core";
import { parsePythonRequirements } from "./pythonManifest.js";
import { createLocalRepoReader } from "./localRepoReader.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../fixtures/sample-python");

describe("parsePythonRequirements", () => {
  it("parses an exact pin", async () => {
    const versions = await parsePythonRequirements(createLocalRepoReader(FIXTURE_ROOT));
    expect(versions.get("requests")).toBe("2.31.0");
  });

  it("follows a -r include and picks up its pin", async () => {
    const versions = await parsePythonRequirements(createLocalRepoReader(FIXTURE_ROOT));
    expect(versions.get("httpx")).toBe("0.27.0");
  });

  it("strips [extras] and ; env markers before matching", async () => {
    const versions = await parsePythonRequirements(createLocalRepoReader(FIXTURE_ROOT));
    expect(versions.get("django")).toBe("4.2.7");
  });

  it("skips unpinned range specifiers", async () => {
    const versions = await parsePythonRequirements(createLocalRepoReader(FIXTURE_ROOT));
    expect(versions.has("flask")).toBe(false);
  });

  it("skips git+ URL dependencies", async () => {
    const versions = await parsePythonRequirements(createLocalRepoReader(FIXTURE_ROOT));
    expect(versions.has("some-git-dep")).toBe(false);
  });

  it("parses the sentry-sdk pin (used by the error-monitoring check)", async () => {
    const versions = await parsePythonRequirements(createLocalRepoReader(FIXTURE_ROOT));
    expect(versions.get("sentry-sdk")).toBe("1.40.0");
  });

  it("picks up an exact pin from pyproject.toml's PEP 621 dependencies array, skipping unpinned ranges and optional-dependencies groups", async () => {
    const versions = await parsePythonRequirements(
      createLocalRepoReader(join(import.meta.dirname, "../../../../fixtures/sample-python-pyproject")),
    );
    expect(versions.get("requests")).toBe("2.31.0");
    expect(versions.get("sentry-sdk")).toBe("1.40.0");
    expect(versions.has("pyyaml")).toBe(false); // range, not an exact pin
    expect(versions.has("pytest")).toBe(false); // optional-dependencies group, out of scope
  });

  it("resolves a real version from uv.lock even when pyproject.toml only declares a range — regression for a real gap found live against Perseus-Computing-LLC/ledger", async () => {
    const versions = await parsePythonRequirements(
      createLocalRepoReader(join(import.meta.dirname, "../../../../fixtures/sample-python-uvlock")),
    );
    expect(versions.get("pyyaml")).toBe("6.0.3");
    expect(versions.get("certifi")).toBe("2026.7.22");
  });

  it("DI refactor parity: a fake in-memory RepoReader over the same fixture content produces identical output to the real local-fs reader", async () => {
    const localVersions = await parsePythonRequirements(createLocalRepoReader(FIXTURE_ROOT));

    const fakeReader = await buildFakeReaderFromFixture(FIXTURE_ROOT, ["requirements.txt", "base.txt"]);
    const fakeVersions = await parsePythonRequirements(fakeReader);

    expect(Object.fromEntries(fakeVersions)).toEqual(Object.fromEntries(localVersions));
  });
});

/** Builds an in-memory RepoReader from real fixture files, standing in for a zip-backed reader in the parity test above. */
async function buildFakeReaderFromFixture(root: string, files: string[]): Promise<RepoReader> {
  const map = new Map<string, string>();
  for (const relPath of files) {
    try {
      map.set(relPath, await readFile(join(root, relPath), "utf-8"));
    } catch {
      // fixture may not have every optional file — fine, parsePythonRequirements handles missing includes gracefully
    }
  }
  return {
    async readFile(path: string) {
      return map.get(path);
    },
    async glob() {
      return [...map.keys()].filter((p) => /^requirements.*\.txt$/i.test(p));
    },
  };
}
