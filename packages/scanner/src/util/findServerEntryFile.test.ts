import { describe, it, expect } from "vitest";
import type { RepoReader } from "@readiness/core";
import { findServerEntryFileViaRepo } from "./findServerEntryFile.js";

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

describe("findServerEntryFileViaRepo", () => {
  it("prefers package.json's main field when it points at a real file", async () => {
    const found = await findServerEntryFileViaRepo(
      fakeRepo({ "package.json": JSON.stringify({ main: "src/entry.js" }), "src/entry.js": "// entry" }),
    );
    expect(found).toBe("src/entry.js");
  });

  it("falls back to a common candidate filename when main points nowhere real", async () => {
    const found = await findServerEntryFileViaRepo(
      fakeRepo({ "package.json": JSON.stringify({ main: "dist/index.js" }), "server.js": "// server" }),
    );
    expect(found).toBe("server.js");
  });

  it("falls back to a common candidate filename when package.json has no main field", async () => {
    const found = await findServerEntryFileViaRepo(fakeRepo({ "package.json": "{}", "app.js": "// app" }));
    expect(found).toBe("app.js");
  });

  it("falls back gracefully when package.json is malformed", async () => {
    const found = await findServerEntryFileViaRepo(fakeRepo({ "package.json": "{not valid json", "index.js": "// index" }));
    expect(found).toBe("index.js");
  });

  it("returns undefined when nothing matches", async () => {
    const found = await findServerEntryFileViaRepo(fakeRepo({ "package.json": "{}" }));
    expect(found).toBeUndefined();
  });
});
