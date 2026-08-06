import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { buildProjectZipFromFileList, buildProjectZipFromDirectoryHandle } from "./buildProjectZip.js";

function fakeFile(relativePath: string, content = "x"): File {
  const file = new File([content], relativePath.split("/").pop()!, { type: "text/plain" });
  Object.defineProperty(file, "webkitRelativePath", { value: relativePath, configurable: true });
  return file;
}

function fakeFileList(files: File[]): FileList {
  const list = files as unknown as FileList & File[];
  return list;
}

describe("buildProjectZipFromFileList", () => {
  it("includes ordinary source files", async () => {
    const files = fakeFileList([fakeFile("my-app/package.json", "{}"), fakeFile("my-app/src/index.ts", "export {}")]);
    const result = await buildProjectZipFromFileList(files);
    expect(result.includedCount).toBe(2);
    expect(result.skippedCount).toBe(0);

    const unzipped = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
    expect(Object.keys(unzipped).sort()).toEqual(["my-app/package.json", "my-app/src/index.ts"]);
  });

  it("skips node_modules, .git, build output, and other hard-excluded directories at any depth", async () => {
    const files = fakeFileList([
      fakeFile("my-app/package.json"),
      fakeFile("my-app/node_modules/react/index.js"),
      fakeFile("my-app/.git/HEAD"),
      fakeFile("my-app/dist/bundle.js"),
      fakeFile("my-app/build/index.html"),
      fakeFile("my-app/.next/cache/x.json"),
      fakeFile("my-app/coverage/lcov.info"),
      fakeFile("my-app/backend/target/classes/Main.class"),
      fakeFile("my-app/backend/venv/lib/x.py"),
      fakeFile("my-app/backend/__pycache__/x.pyc"),
      fakeFile("my-app/backend/thing.egg-info/PKG-INFO"),
    ]);
    const result = await buildProjectZipFromFileList(files);
    expect(result.includedCount).toBe(1);
    expect(result.skippedCount).toBe(10);

    const unzipped = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
    expect(Object.keys(unzipped)).toEqual(["my-app/package.json"]);
  });

  it("produces a File named project.zip with the zip mime type", async () => {
    const result = await buildProjectZipFromFileList(fakeFileList([fakeFile("my-app/package.json")]));
    expect(result.file.name).toBe("project.zip");
    expect(result.file.type).toBe("application/zip");
  });

  it("reports filtering progress over every file, then reading progress over only the included ones, then a final zipping phase", async () => {
    const files = fakeFileList([
      fakeFile("my-app/package.json"),
      fakeFile("my-app/src/index.ts"),
      fakeFile("my-app/node_modules/react/index.js"),
    ]);
    const updates: Array<Record<string, unknown>> = [];
    await buildProjectZipFromFileList(files, (p) => updates.push({ ...p }));

    expect(updates[0]).toEqual({ phase: "filtering", completed: 0, total: 3 });
    const filteringUpdates = updates.filter((u) => u.phase === "filtering");
    expect(filteringUpdates.at(-1)).toEqual({ phase: "filtering", completed: 3, total: 3 });

    const readingUpdates = updates.filter((u) => u.phase === "reading");
    expect(readingUpdates[0]).toEqual({ phase: "reading", completed: 0, total: 2 });
    expect(readingUpdates.at(-1)).toEqual({ phase: "reading", completed: 2, total: 2 });

    expect(updates.at(-1)).toEqual({ phase: "zipping", completed: 2, total: 2 });
  });

  it("yields periodically while filtering a large FileList so progress can actually be reported mid-scan (not just at the very end)", async () => {
    const files = fakeFileList(
      Array.from({ length: 2500 }, (_, i) =>
        i % 10 === 0 ? fakeFile(`my-app/src/file${i}.ts`) : fakeFile(`my-app/node_modules/pkg${i}/index.js`),
      ),
    );
    const updates: Array<Record<string, unknown>> = [];
    const result = await buildProjectZipFromFileList(files, (p) => updates.push({ ...p }));

    expect(result.includedCount).toBe(250);
    expect(result.skippedCount).toBe(2250);

    const filteringUpdates = updates.filter((u) => u.phase === "filtering");
    // Yields every 1000 items over 2500 total: reported at 0 (start), 1000, 2000, and 2500 (final) — more than
    // just a single start/end pair, proving intermediate progress is actually observable, not just before/after.
    expect(filteringUpdates.length).toBeGreaterThan(2);
    expect(filteringUpdates.map((u) => u.completed)).toEqual([0, 1000, 2000, 2500]);
  });
});

type FakeEntry = { kind: "file"; name: string; content: string } | { kind: "directory"; name: string; children: FakeEntry[] };

function fakeDirectoryHandle(children: FakeEntry[]): FileSystemDirectoryHandle {
  return {
    kind: "directory",
    async *entries() {
      for (const child of children) {
        if (child.kind === "directory") {
          yield [child.name, fakeDirectoryHandle(child.children)];
        } else {
          yield [
            child.name,
            {
              kind: "file",
              async getFile() {
                return new File([child.content], child.name, { type: "text/plain" });
              },
            },
          ];
        }
      }
    },
  } as unknown as FileSystemDirectoryHandle;
}

describe("buildProjectZipFromDirectoryHandle", () => {
  it("includes ordinary source files with correctly nested paths", async () => {
    const root = fakeDirectoryHandle([
      { kind: "file", name: "package.json", content: "{}" },
      { kind: "directory", name: "src", children: [{ kind: "file", name: "index.ts", content: "export {}" }] },
    ]);
    const result = await buildProjectZipFromDirectoryHandle(root);
    expect(result.includedCount).toBe(2);
    expect(result.skippedCount).toBe(0);

    const unzipped = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
    expect(Object.keys(unzipped).sort()).toEqual(["package.json", "src/index.ts"]);
  });

  it("never descends into an excluded directory — its contents are never even enumerated", async () => {
    const enumeratedInsideNodeModules: string[] = [];
    const root: FileSystemDirectoryHandle = {
      kind: "directory",
      async *entries() {
        yield ["package.json", { kind: "file", async getFile() { return new File(["{}"], "package.json"); } }];
        yield [
          "node_modules",
          {
            kind: "directory",
            async *entries() {
              enumeratedInsideNodeModules.push("react");
              yield ["react", { kind: "directory", async *entries() {} }];
            },
          },
        ];
      },
    } as unknown as FileSystemDirectoryHandle;

    const result = await buildProjectZipFromDirectoryHandle(root);
    expect(result.includedCount).toBe(1);
    expect(result.skippedCount).toBe(1);
    expect(enumeratedInsideNodeModules).toEqual([]); // proves we pruned before ever calling entries() on it

    const unzipped = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
    expect(Object.keys(unzipped)).toEqual(["package.json"]);
  });

  it("reports live scanning progress with a running count, then reading progress, then a final zipping phase", async () => {
    const root = fakeDirectoryHandle([
      { kind: "file", name: "a.ts", content: "a" },
      { kind: "file", name: "b.ts", content: "b" },
    ]);
    const updates: Array<Record<string, unknown>> = [];
    await buildProjectZipFromDirectoryHandle(root, (p) => updates.push({ ...p }));

    expect(updates[0]).toEqual({ phase: "scanning", foundCount: 0 });
    const scanningUpdates = updates.filter((u) => u.phase === "scanning");
    expect(scanningUpdates.at(-1)).toEqual({ phase: "scanning", foundCount: 2 });

    const readingUpdates = updates.filter((u) => u.phase === "reading");
    expect(readingUpdates[0]).toEqual({ phase: "reading", completed: 0, total: 2 });
    expect(readingUpdates.at(-1)).toEqual({ phase: "reading", completed: 2, total: 2 });

    expect(updates.at(-1)).toEqual({ phase: "zipping", completed: 2, total: 2 });
  });
});
