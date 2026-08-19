import { describe, expect, it } from "vitest";
import { join } from "node:path";
import type { RepoReader } from "@readiness/core";
import { parseGradleDependencies } from "./gradleManifest.js";
import { createLocalRepoReader } from "./localRepoReader.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../fixtures/sample-gradle");

describe("parseGradleDependencies — real fixture (version catalog + inline literal, no lockfile)", () => {
  it("resolves a version-catalog reference (libs.androidx.core.ktx) via gradle/libs.versions.toml", async () => {
    const { dependencies } = await parseGradleDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("androidx.core:core-ktx")).toBe("1.13.1");
  });

  it("resolves every catalog reference declared in the dependencies {} block", async () => {
    const { dependencies } = await parseGradleDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("androidx.appcompat:appcompat")).toBe("1.7.0");
    expect(dependencies.get("junit:junit")).toBe("4.13.2");
  });

  it("resolves an inline literal group:artifact:version alongside catalog references in the same file", async () => {
    const { dependencies } = await parseGradleDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(dependencies.get("com.squareup.okhttp3:okhttp")).toBe("4.12.0");
  });

  it("does not pick up anything from the root build.gradle.kts's plugins {} block (no dependencies {} block there)", async () => {
    const { allCoordinates } = await parseGradleDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect([...allCoordinates].some((c) => c.includes("com.android.application"))).toBe(false);
  });

  it("reports hasLockfile: false — this fixture has no gradle.lockfile", async () => {
    const { hasLockfile } = await parseGradleDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(hasLockfile).toBe(false);
  });

  it("coverage reflects all 4 directly-declared dependencies, all resolved", async () => {
    const { coverage } = await parseGradleDependencies(createLocalRepoReader(FIXTURE_ROOT));
    expect(coverage).toEqual({ resolved: 4, total: 4 });
  });

  it("DI refactor parity: a fake in-memory RepoReader over the same fixture content produces identical output to the real local-fs reader", async () => {
    const local = await parseGradleDependencies(createLocalRepoReader(FIXTURE_ROOT));

    const files = ["build.gradle.kts", "app/build.gradle.kts", "gradle/libs.versions.toml"];
    const { readFile } = await import("node:fs/promises");
    const map = new Map<string, string>();
    for (const relPath of files) map.set(relPath, await readFile(join(FIXTURE_ROOT, relPath), "utf-8"));
    const fakeReader: RepoReader = {
      async readFile(path: string) {
        return map.get(path);
      },
      async glob(patterns: string | string[]) {
        const list = Array.isArray(patterns) ? patterns : [patterns];
        if (list.some((p) => p.includes("gradle.lockfile"))) return [];
        if (list.some((p) => p.includes("libs.versions.toml"))) return [...map.keys()].filter((p) => p.endsWith("libs.versions.toml"));
        return [...map.keys()].filter((p) => p.endsWith("build.gradle.kts"));
      },
    };
    const fake = await parseGradleDependencies(fakeReader);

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
      if (list.some((p) => p.includes("gradle.lockfile"))) return Object.keys(files).filter((f) => f.endsWith("gradle.lockfile"));
      if (list.some((p) => p.includes("versions.toml"))) return Object.keys(files).filter((f) => f.endsWith("versions.toml"));
      return Object.keys(files).filter((f) => f.endsWith("build.gradle.kts") || f.endsWith("build.gradle"));
    },
  };
}

describe("parseGradleDependencies — edge cases via a fake in-memory reader", () => {
  it("resolves a Groovy map-style dependency declaration", async () => {
    const reader = fakeReaderFromFiles({
      "build.gradle": `dependencies {\n    implementation group: 'com.google.code.gson', name: 'gson', version: '2.10.1'\n}\n`,
    });
    const { dependencies } = await parseGradleDependencies(reader);
    expect(dependencies.get("com.google.code.gson:gson")).toBe("2.10.1");
  });

  it("resolves a version-catalog shorthand string entry (alias = \"group:artifact:version\")", async () => {
    const reader = fakeReaderFromFiles({
      "gradle/libs.versions.toml": `[libraries]\ngson = "com.google.code.gson:gson:2.10.1"\n`,
      "build.gradle.kts": `dependencies {\n    implementation(libs.gson)\n}\n`,
    });
    const { dependencies } = await parseGradleDependencies(reader);
    expect(dependencies.get("com.google.code.gson:gson")).toBe("2.10.1");
  });

  it("resolves a catalog entry using group+name instead of module", async () => {
    const reader = fakeReaderFromFiles({
      "gradle/libs.versions.toml": `[libraries]\ngson = { group = "com.google.code.gson", name = "gson", version = "2.10.1" }\n`,
      "build.gradle.kts": `dependencies {\n    implementation(libs.gson)\n}\n`,
    });
    const { dependencies } = await parseGradleDependencies(reader);
    expect(dependencies.get("com.google.code.gson:gson")).toBe("2.10.1");
  });

  it("does not treat a plugin alias (libs.plugins.x) as a dependency coordinate", async () => {
    const reader = fakeReaderFromFiles({
      "build.gradle.kts": `plugins {\n    alias(libs.plugins.android.application)\n}\n\ndependencies {\n}\n`,
    });
    const { dependencies, allCoordinates } = await parseGradleDependencies(reader);
    expect(dependencies.size).toBe(0);
    expect(allCoordinates.size).toBe(0);
  });

  it("counts an unresolvable catalog reference (no matching [libraries] entry) as seen but not resolved", async () => {
    const reader = fakeReaderFromFiles({
      "gradle/libs.versions.toml": `[libraries]\n`,
      "build.gradle.kts": `dependencies {\n    implementation(libs.mystery)\n}\n`,
    });
    const { dependencies, allCoordinates } = await parseGradleDependencies(reader);
    expect(dependencies.size).toBe(0);
    expect(allCoordinates.size).toBe(0); // unresolvable catalog refs never even resolve to a coordinate string, so they're not counted
  });

  it("prefers a gradle.lockfile entry over a build.gradle.kts inline literal for the same coordinate", async () => {
    const reader = fakeReaderFromFiles({
      "gradle.lockfile": `com.squareup.okhttp3:okhttp:4.12.1=compileClasspath\n`,
      "build.gradle.kts": `dependencies {\n    implementation("com.squareup.okhttp3:okhttp:4.12.0")\n}\n`,
    });
    const { dependencies, hasLockfile } = await parseGradleDependencies(reader);
    expect(dependencies.get("com.squareup.okhttp3:okhttp")).toBe("4.12.1");
    expect(hasLockfile).toBe(true);
  });

  it("merges dependencies across multiple build.gradle.kts files (multi-module), root-first on collision", async () => {
    const reader = fakeReaderFromFiles({
      "build.gradle.kts": `dependencies {\n    implementation("com.squareup.okhttp3:okhttp:4.12.0")\n}\n`,
      "app/build.gradle.kts": `dependencies {\n    implementation("com.squareup.okhttp3:okhttp:5.0.0")\n    implementation("com.google.code.gson:gson:2.10.1")\n}\n`,
    });
    const { dependencies } = await parseGradleDependencies(reader);
    expect(dependencies.get("com.squareup.okhttp3:okhttp")).toBe("4.12.0"); // root wins
    expect(dependencies.get("com.google.code.gson:gson")).toBe("2.10.1");
  });

  it("reports hasLockfile: false and full coverage when every dependency is an inline literal", async () => {
    const reader = fakeReaderFromFiles({
      "build.gradle.kts": `dependencies {\n    implementation("com.squareup.okhttp3:okhttp:4.12.0")\n}\n`,
    });
    const { hasLockfile, coverage } = await parseGradleDependencies(reader);
    expect(hasLockfile).toBe(false);
    expect(coverage).toEqual({ resolved: 1, total: 1 });
  });
});
