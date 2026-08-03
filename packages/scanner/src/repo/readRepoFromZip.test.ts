import { describe, expect, it } from "vitest";
import { zipSync, type Zippable } from "fflate";
import { readRepoFromZip, ZipRejectedError } from "./readRepoFromZip.js";

const enc = new TextEncoder();

function buildZip(files: Record<string, string>, storeUncompressed: string[] = []): Uint8Array {
  const shape: Zippable = {};
  for (const [path, content] of Object.entries(files)) {
    const bytes = enc.encode(content);
    shape[path] = storeUncompressed.includes(path) ? [bytes, { level: 0 }] : bytes;
  }
  return zipSync(shape);
}

describe("readRepoFromZip", () => {
  it("strips a single common wrapping folder (GitHub-style download zip)", async () => {
    const zip = buildZip({
      "myrepo/package.json": '{"name":"myrepo"}',
      "myrepo/src/index.ts": "export {}",
    });
    const { repo } = await readRepoFromZip(zip);
    expect(await repo.readFile("package.json")).toBe('{"name":"myrepo"}');
    expect(await repo.readFile("src/index.ts")).toBe("export {}");
  });

  it("does not strip anything when files already sit at the root", async () => {
    const zip = buildZip({
      "package.json": '{"name":"myrepo"}',
      "src/index.ts": "export {}",
    });
    const { repo } = await readRepoFromZip(zip);
    expect(await repo.readFile("package.json")).toBe('{"name":"myrepo"}');
  });

  it("skips hard-excluded paths (node_modules, .next) but keeps real source", async () => {
    const zip = buildZip({
      "package.json": "{}",
      "node_modules/lodash/index.js": "module.exports = {}",
      ".next/cache/webpack/foo.js": "// build output",
    });
    const { repo, warnings } = await readRepoFromZip(zip);
    const matched = await repo.glob(["**/*"]);
    expect(matched).not.toContain("node_modules/lodash/index.js");
    expect(matched).not.toContain(".next/cache/webpack/foo.js");
    expect(matched).toContain("package.json");
    expect(warnings.some((w) => w.includes("excluded paths"))).toBe(true);
  });

  it("allowlists conventional coverage-report basenames past the coverage/target hard-excludes", async () => {
    const zip = buildZip({
      "package.json": "{}",
      "coverage/coverage-summary.json": '{"total":{"lines":{"pct":90}}}',
      "coverage/lcov-report/index.html": "<html></html>",
      "target/site/jacoco/jacoco.xml": "<report></report>",
      "target/classes/Foo.class": "binary-ish",
    });
    const { repo } = await readRepoFromZip(zip);
    expect(await repo.readFile("coverage/coverage-summary.json")).toBe('{"total":{"lines":{"pct":90}}}');
    expect(await repo.readFile("target/site/jacoco/jacoco.xml")).toBe("<report></report>");
    // only the exact allowlisted basenames survive — the rest of coverage/** and target/** stays excluded
    expect(await repo.readFile("coverage/lcov-report/index.html")).toBeUndefined();
    expect(await repo.readFile("target/classes/Foo.class")).toBeUndefined();
  });

  it("drops zip-slip attempts (parent traversal and absolute paths) and never surfaces them as readable", async () => {
    const zip = buildZip({
      "package.json": "{}",
      "../../etc/passwd": "root:x:0:0",
      "/etc/shadow": "root:x:0:0",
    });
    const { repo, warnings } = await readRepoFromZip(zip);
    const matched = await repo.glob(["**/*"]);
    expect(matched.some((p) => p.includes("etc/passwd") || p.includes("etc/shadow"))).toBe(false);
    expect(warnings.some((w) => w.includes("unsafe"))).toBe(true);
  });

  it("skips a single oversized entry (via warnings) without affecting the rest of the scan", async () => {
    const zip = buildZip({
      "package.json": "{}",
      // highly compressible so the whole zip stays well under the 4MB
      // outer limit, while its reported uncompressed size exceeds the
      // 5MB per-entry cap
      "huge.txt": "A".repeat(6 * 1024 * 1024),
    });
    const { repo, warnings } = await readRepoFromZip(zip);
    expect(await repo.readFile("package.json")).toBe("{}");
    expect(await repo.readFile("huge.txt")).toBeUndefined();
    expect(warnings.some((w) => w.includes("per-file limit"))).toBe(true);
  });

  it("stops accepting entries once the running uncompressed total exceeds the total budget", async () => {
    const files: Record<string, string> = { "package.json": "{}" };
    // 13 * 4MB = 52MB uncompressed, each individually under the 5MB
    // per-entry cap, but the running total blows the 50MB budget partway
    // through — highly compressible so the zip itself stays tiny.
    for (let i = 0; i < 13; i++) {
      files[`big-${i}.txt`] = "B".repeat(4 * 1024 * 1024);
    }
    const zip = buildZip(files);
    const { warnings } = await readRepoFromZip(zip);
    expect(warnings.some((w) => w.includes("total size budget"))).toBe(true);
  });

  it("stops accepting entries once the entry-count cap is reached", async () => {
    const files: Record<string, string> = { "package.json": "{}" };
    for (let i = 0; i < 5010; i++) {
      files[`f${i}.txt`] = "x";
    }
    const zip = buildZip(files);
    const { warnings } = await readRepoFromZip(zip);
    expect(warnings.some((w) => w.includes("file limit"))).toBe(true);
  });

  it("rejects the whole upload outright when the compressed zip itself is too large", async () => {
    // stored, not deflated — guarantees compressed size ~= 5MB, over the 4MB outer cap
    const zip = buildZip({ "big.bin": "R".repeat(5 * 1024 * 1024) }, ["big.bin"]);
    await expect(readRepoFromZip(zip)).rejects.toBeInstanceOf(ZipRejectedError);
  });
});
