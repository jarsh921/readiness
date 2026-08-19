import { describe, it, expect } from "vitest";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { inMemorySessionStoreCheck } from "./inMemorySessionStore.js";

function fakeRepo(packageJson: Record<string, unknown>): RepoHandle {
  return {
    rootDir: "acme/widgets",
    async readFile() {
      return undefined;
    },
    async glob() {
      return [];
    },
    packageJson,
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
      passiveSignals: { detectedEcosystems: ["npm"] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("inMemorySessionStoreCheck", () => {
  it("finds nothing when express-session isn't a dependency at all", async () => {
    const findings = await inMemorySessionStoreCheck.run(baseInput(fakeRepo({ dependencies: { express: "^4.0.0" } })));
    expect(findings).toEqual([]);
  });

  it("flags express-session with no production store dependency present", async () => {
    const findings = await inMemorySessionStoreCheck.run(baseInput(fakeRepo({ dependencies: { "express-session": "^1.18.0" } })));
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("express-session with no production session store configured");
  });

  it("finds nothing when connect-redis is also a dependency", async () => {
    const findings = await inMemorySessionStoreCheck.run(
      baseInput(fakeRepo({ dependencies: { "express-session": "^1.18.0", "connect-redis": "^7.0.0" } })),
    );
    expect(findings).toEqual([]);
  });

  it("finds nothing when the store package is only a devDependency but still present", async () => {
    const findings = await inMemorySessionStoreCheck.run(
      baseInput(fakeRepo({ dependencies: { "express-session": "^1.18.0" }, devDependencies: { "connect-pg-simple": "^9.0.0" } })),
    );
    expect(findings).toEqual([]);
  });

  it("skips repos with no npm ecosystem detected", async () => {
    const input = baseInput(fakeRepo({ dependencies: { "express-session": "^1.18.0" } }));
    input.ctx.passiveSignals.detectedEcosystems = [];
    const findings = await inMemorySessionStoreCheck.run(input);
    expect(findings).toEqual([]);
  });

  it("returns no findings when there is no repo target", async () => {
    const findings = await inMemorySessionStoreCheck.run({
      ctx: {
        target: { hasRepo: false },
        intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
        passiveSignals: { detectedEcosystems: ["npm"] },
        flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
      },
    });
    expect(findings).toEqual([]);
  });
});
