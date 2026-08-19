import { describe, it, expect } from "vitest";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { missingProcessCrashHandlerCheck } from "./missingProcessCrashHandler.js";

function fakeRepo(packageJson: Record<string, unknown>, files: Record<string, string> = {}): RepoHandle {
  return {
    rootDir: "acme/widgets",
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return Object.keys(files);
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

function baseInput(repo: RepoHandle, detectedFramework?: "next" | "unknown"): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ["npm"], detectedFramework },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("missingProcessCrashHandlerCheck", () => {
  it("finds nothing when no known server framework is a dependency", async () => {
    const findings = await missingProcessCrashHandlerCheck.run(baseInput(fakeRepo({ dependencies: { lodash: "^4.0.0" } })));
    expect(findings).toEqual([]);
  });

  it("flags express with no handler anywhere in the repo, as a fixable (green) finding pointing at the detected entry file", async () => {
    const findings = await missingProcessCrashHandlerCheck.run(
      baseInput(fakeRepo({ dependencies: { express: "^4.19.0" } }, { "server.js": "const app = express(); app.listen(3000);" })),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("no global uncaughtException/unhandledRejection handler");
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].locator?.file).toBe("server.js");
    expect(findings[0].id).toBe("reliability.missing-process-crash-handler:server.js");
  });

  it("falls back to package.json as the locator when no entry file can be found", async () => {
    const findings = await missingProcessCrashHandlerCheck.run(baseInput(fakeRepo({ dependencies: { express: "^4.19.0" } }, {})));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("package.json");
  });

  it("finds nothing when a handler is present", async () => {
    const findings = await missingProcessCrashHandlerCheck.run(
      baseInput(fakeRepo({ dependencies: { express: "^4.19.0" } }, { "server.js": "process.on('uncaughtException', (e) => { console.error(e); process.exit(1); });" })),
    );
    expect(findings).toEqual([]);
  });

  it("does not count a handler mentioned only in a comment", async () => {
    const findings = await missingProcessCrashHandlerCheck.run(
      baseInput(fakeRepo({ dependencies: { express: "^4.19.0" } }, { "server.js": "// TODO: process.on('uncaughtException', handler)" })),
    );
    expect(findings).toHaveLength(1);
  });

  it("skips Next.js projects even if express happens to be a dependency", async () => {
    const findings = await missingProcessCrashHandlerCheck.run(baseInput(fakeRepo({ dependencies: { express: "^4.19.0", next: "^15.0.0" } }, {}), "next"));
    expect(findings).toEqual([]);
  });

  it("returns no findings when there is no repo target", async () => {
    const findings = await missingProcessCrashHandlerCheck.run({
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
