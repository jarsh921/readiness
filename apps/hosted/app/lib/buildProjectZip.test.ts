import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { buildProjectZip } from "./buildProjectZip.js";

function fakeFile(relativePath: string, content = "x"): File {
  const file = new File([content], relativePath.split("/").pop()!, { type: "text/plain" });
  Object.defineProperty(file, "webkitRelativePath", { value: relativePath, configurable: true });
  return file;
}

function fakeFileList(files: File[]): FileList {
  const list = files as unknown as FileList & File[];
  return list;
}

describe("buildProjectZip", () => {
  it("includes ordinary source files", async () => {
    const files = fakeFileList([fakeFile("my-app/package.json", "{}"), fakeFile("my-app/src/index.ts", "export {}")]);
    const result = await buildProjectZip(files);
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
    const result = await buildProjectZip(files);
    expect(result.includedCount).toBe(1);
    expect(result.skippedCount).toBe(10);

    const unzipped = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
    expect(Object.keys(unzipped)).toEqual(["my-app/package.json"]);
  });

  it("produces a File named project.zip with the zip mime type", async () => {
    const result = await buildProjectZip(fakeFileList([fakeFile("my-app/package.json")]));
    expect(result.file.name).toBe("project.zip");
    expect(result.file.type).toBe("application/zip");
  });

  it("reports reading progress per included file (excluded files never count toward total) and a final zipping phase", async () => {
    const files = fakeFileList([
      fakeFile("my-app/package.json"),
      fakeFile("my-app/src/index.ts"),
      fakeFile("my-app/node_modules/react/index.js"),
    ]);
    const updates: Array<{ phase: string; completed: number; total: number }> = [];
    await buildProjectZip(files, (p) => updates.push({ ...p }));

    expect(updates[0]).toEqual({ phase: "reading", completed: 0, total: 2 });
    const readingUpdates = updates.filter((u) => u.phase === "reading");
    expect(readingUpdates.at(-1)).toEqual({ phase: "reading", completed: 2, total: 2 });
    expect(updates.at(-1)).toEqual({ phase: "zipping", completed: 2, total: 2 });
  });
});
