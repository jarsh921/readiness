import { describe, it, expect } from "vitest";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { missingExceptionHandlerJavaCheck } from "./missingExceptionHandlerJava.js";

function fakeRepo(files: Record<string, string>, mavenAllCoordinates: Set<string>, gradleAllCoordinates: Set<string> = new Set()): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return Object.keys(files).filter((f) => f.endsWith(".java") || f.endsWith(".kt"));
    },
    packageJson: {},
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates,
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates: new Set(),
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates,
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
      passiveSignals: { detectedEcosystems: ["maven"] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

const SPRING_COORDS = new Set(["org.springframework.boot:spring-boot-starter-web"]);

describe("missingExceptionHandlerJavaCheck", () => {
  it("returns [] entirely when the project isn't Spring", async () => {
    const repo = fakeRepo({ "Main.java": "public class Main {}" }, new Set());
    const findings = await missingExceptionHandlerJavaCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("returns [] when a @RestControllerAdvice class already exists", async () => {
    const repo = fakeRepo(
      {
        "SomeController.java": "@RestController\npublic class SomeController {}",
        "GlobalHandler.java": "@RestControllerAdvice\npublic class GlobalHandler {}",
      },
      SPRING_COORDS,
    );
    const findings = await missingExceptionHandlerJavaCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("attaches a locator pointing to the first real controller file when no handler exists", async () => {
    const repo = fakeRepo(
      {
        "Application.java": "public class Application {}",
        "SomeController.java": "@RestController\npublic class SomeController {}",
      },
      SPRING_COORDS,
    );
    const findings = await missingExceptionHandlerJavaCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toEqual({ file: "SomeController.java" });
  });

  it("omits the locator (not a fake one) when no controller file exists either", async () => {
    const repo = fakeRepo({ "Application.java": "public class Application {}" }, SPRING_COORDS);
    const findings = await missingExceptionHandlerJavaCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toBeUndefined();
  });

  it("detects Spring via gradleAllCoordinates and scans .kt files for a Kotlin+Gradle+Spring project", async () => {
    const repo = fakeRepo(
      { "SomeController.kt": "@RestController\nclass SomeController" },
      new Set(),
      new Set(["org.springframework.boot:spring-boot-starter-web"]),
    );
    const findings = await missingExceptionHandlerJavaCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toEqual({ file: "SomeController.kt" });
  });
});
