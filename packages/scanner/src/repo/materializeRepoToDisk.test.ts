import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RepoReader } from "@readiness/core";
import { materializeRepoToDisk } from "./materializeRepoToDisk.js";

function fakeRepo(files: Record<string, string>): RepoReader {
  return {
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return Object.keys(files);
    },
  };
}

describe("materializeRepoToDisk", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("writes every file, creating nested directories as needed", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-materialize-"));
    const repo = fakeRepo({
      "package.json": '{"name":"app"}',
      "src/api/list.ts": "export function list() {}",
      "src/api/nested/deep.ts": "export const x = 1;",
    });

    const result = await materializeRepoToDisk(repo, dir);

    expect(result.fileCount).toBe(3);
    expect(await readFile(join(dir, "package.json"), "utf-8")).toBe('{"name":"app"}');
    expect(await readFile(join(dir, "src", "api", "list.ts"), "utf-8")).toBe("export function list() {}");
    expect(await readFile(join(dir, "src", "api", "nested", "deep.ts"), "utf-8")).toBe("export const x = 1;");
  });

  it("returns a zero count for an empty repo without erroring", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-materialize-"));
    const result = await materializeRepoToDisk(fakeRepo({}), dir);
    expect(result.fileCount).toBe(0);
  });
});
