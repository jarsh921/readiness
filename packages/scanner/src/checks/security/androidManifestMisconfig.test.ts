import { describe, it, expect } from "vitest";
import { join } from "node:path";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { androidManifestMisconfigCheck } from "./androidManifestMisconfig.js";
import { createLocalRepoReader } from "../../repo/localRepoReader.js";
import { buildRepoHandleFromReader } from "../../repo/buildRepoHandle.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../../fixtures/sample-gradle");

function fakeRepo(manifestXml: string): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return path === "app/src/main/AndroidManifest.xml" ? manifestXml : undefined;
    },
    async glob() {
      return ["app/src/main/AndroidManifest.xml"];
    },
    packageJson: {},
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates: new Set(),
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates: new Set(),
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
  };
}

function baseInput(repo: RepoHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ["gradle"] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

function wrap(applicationXml: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n<application ${applicationXml}</application>\n</manifest>\n`;
}

describe("androidManifestMisconfigCheck — real fixture (fixtures/sample-gradle)", () => {
  it("flags allowBackup, the non-launcher exported activity, and the exported provider; does not flag the launcher activity, the non-exported service, or the permission-guarded receiver", async () => {
    const repo = await buildRepoHandleFromReader(createLocalRepoReader(FIXTURE_ROOT), FIXTURE_ROOT);
    const findings = await androidManifestMisconfigCheck.run(baseInput(repo));
    const ids = findings.map((f) => f.id);

    expect(ids).toContain("security.android-manifest-misconfig:allow-backup");
    expect(ids).toContain("security.android-manifest-misconfig:exported:activity:.ShareActivity");
    expect(ids).toContain("security.android-manifest-misconfig:exported-provider:.SampleProvider");

    expect(ids.some((id) => id.includes("MainActivity"))).toBe(false);
    expect(ids.some((id) => id.includes("SyncService"))).toBe(false);
    expect(ids.some((id) => id.includes("BootReceiver"))).toBe(false);
    expect(findings.every((f) => f.id !== "security.android-manifest-misconfig:debuggable")).toBe(true);
    expect(findings.every((f) => f.id !== "security.android-manifest-misconfig:cleartext-traffic")).toBe(true);
  });
});

describe("androidManifestMisconfigCheck — allowBackup", () => {
  it("flags when explicitly true", async () => {
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(wrap('android:allowBackup="true">'))));
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:allow-backup")).toBe(true);
  });

  it("flags when omitted entirely — the real Android default is true", async () => {
    // A totally attribute-less <application></application> parses to an
    // empty string, not an object, in fast-xml-parser — not a realistic
    // manifest shape (every real one has at least an icon/label), so this
    // includes an unrelated attribute to keep the parsed node a real object,
    // same as any real manifest would be.
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(wrap('android:label="@string/app_name">'))));
    const finding = findings.find((f) => f.id === "security.android-manifest-misconfig:allow-backup");
    expect(finding).toBeDefined();
    expect(finding?.detail).toContain("defaults to true");
  });

  it("does not flag when explicitly false", async () => {
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(wrap('android:allowBackup="false">'))));
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:allow-backup")).toBe(false);
  });
});

describe("androidManifestMisconfigCheck — debuggable", () => {
  it("flags when explicitly hardcoded true", async () => {
    const findings = await androidManifestMisconfigCheck.run(
      baseInput(fakeRepo(wrap('android:allowBackup="false" android:debuggable="true">'))),
    );
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:debuggable")).toBe(true);
  });

  it("does not flag when omitted — build variants set this normally", async () => {
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(wrap('android:allowBackup="false">'))));
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:debuggable")).toBe(false);
  });
});

describe("androidManifestMisconfigCheck — cleartext traffic", () => {
  it("flags when explicitly true", async () => {
    const findings = await androidManifestMisconfigCheck.run(
      baseInput(fakeRepo(wrap('android:allowBackup="false" android:usesCleartextTraffic="true">'))),
    );
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:cleartext-traffic")).toBe(true);
  });

  it("does not flag when omitted — the platform default is HTTPS-only on modern targetSdk", async () => {
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(wrap('android:allowBackup="false">'))));
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:cleartext-traffic")).toBe(false);
  });
});

describe("androidManifestMisconfigCheck — exported components", () => {
  it("does not flag an exported activity that has a permission set", async () => {
    const xml = wrap(
      'android:allowBackup="false">\n<activity android:name=".Foo" android:exported="true" android:permission="com.example.PERM" />',
    );
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id.includes("exported:activity"))).toBe(false);
  });

  it("does not flag a component with exported=\"false\"", async () => {
    const xml = wrap('android:allowBackup="false">\n<service android:name=".Foo" android:exported="false" />');
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id.includes("exported:service"))).toBe(false);
  });

  it("does not flag a component with exported omitted entirely (implicit default is never assumed)", async () => {
    const xml = wrap('android:allowBackup="false">\n<receiver android:name=".Foo" />');
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id.includes("exported:receiver"))).toBe(false);
  });

  it("flags an exported receiver with no permission", async () => {
    const xml = wrap('android:allowBackup="false">\n<receiver android:name=".Foo" android:exported="true" />');
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:exported:receiver:.Foo")).toBe(true);
  });

  it("does not flag a launcher activity even though it's exported with no permission", async () => {
    const xml = wrap(
      'android:allowBackup="false">\n<activity android:name=".Main" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN" /><category android:name="android.intent.category.LAUNCHER" /></intent-filter></activity>',
    );
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id.includes("exported:activity"))).toBe(false);
  });

  it("still flags a second exported activity with an intent-filter that ISN'T the launcher", async () => {
    const xml = wrap(
      'android:allowBackup="false">\n<activity android:name=".Main" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN" /><category android:name="android.intent.category.LAUNCHER" /></intent-filter></activity>\n<activity android:name=".DeepLink" android:exported="true"><intent-filter><action android:name="android.intent.action.VIEW" /></intent-filter></activity>',
    );
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:exported:activity:.DeepLink")).toBe(true);
  });
});

describe("androidManifestMisconfigCheck — exported providers", () => {
  it("flags an exported provider with none of permission/readPermission/writePermission set", async () => {
    const xml = wrap('android:allowBackup="false">\n<provider android:name=".Foo" android:authorities="x" android:exported="true" />');
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id === "security.android-manifest-misconfig:exported-provider:.Foo")).toBe(true);
  });

  it("does not flag when readPermission and writePermission are both set", async () => {
    const xml = wrap(
      'android:allowBackup="false">\n<provider android:name=".Foo" android:authorities="x" android:exported="true" android:readPermission="a" android:writePermission="b" />',
    );
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id.includes("exported-provider"))).toBe(false);
  });

  it("does not flag a non-exported provider", async () => {
    const xml = wrap('android:allowBackup="false">\n<provider android:name=".Foo" android:authorities="x" android:exported="false" />');
    const findings = await androidManifestMisconfigCheck.run(baseInput(fakeRepo(xml)));
    expect(findings.some((f) => f.id.includes("exported-provider"))).toBe(false);
  });
});

describe("androidManifestMisconfigCheck — no manifest / no repo", () => {
  it("returns [] when no AndroidManifest.xml is found at all", async () => {
    const repo: RepoHandle = {
      ...fakeRepo(""),
      async glob() {
        return [];
      },
    };
    const findings = await androidManifestMisconfigCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("returns [] when there is no repo target", async () => {
    const findings = await androidManifestMisconfigCheck.run({
      ctx: {
        target: { hasRepo: false },
        intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
        passiveSignals: { detectedEcosystems: [] },
        flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
      },
    });
    expect(findings).toEqual([]);
  });
});
