import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, LiveHandle, RepoHandle } from "@readiness/core";
import { corsMisconfigCheck, deriveNextApiRoutePaths } from "./corsMisconfig.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter((f) => isMatch(f, patterns));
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

function headersFrom(record: Record<string, string>): Headers {
  return new Headers(record);
}

/** GET always returns a bare wildcard, no credentials, at "/". OPTIONS response is controlled by allowMethodsHeader (undefined = no header at all, simulating a server that doesn't answer preflights meaningfully). */
function fakeLiveForCors(allowMethodsHeader: string | undefined): LiveHandle {
  return {
    baseUrl: "https://example.com",
    async fetchPage(_path: string, init?: RequestInit) {
      if (init?.method === "OPTIONS") {
        return {
          status: 204,
          headers: allowMethodsHeader === undefined ? headersFrom({}) : headersFrom({ "access-control-allow-methods": allowMethodsHeader }),
          body: "",
        };
      }
      return { status: 200, headers: headersFrom({ "access-control-allow-origin": "*" }), body: "" };
    },
    crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
  };
}

function baseInput(live: LiveHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: false },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: [] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    live,
  };
}

describe("corsMisconfigCheck — mutating-method preflight probe", () => {
  it("flags the mutating-method variant when a CORS preflight confirms POST is allowed under the same wildcard", async () => {
    const findings = await corsMisconfigCheck.run(baseInput(fakeLiveForCors("GET, POST, OPTIONS")));
    const rootFinding = findings.find((f) => f.locator?.url === "https://example.com/");
    expect(rootFinding?.id).toBe("security.cors-misconfig-mutating:/");
    expect(rootFinding?.severity).toBe(6);
    expect(rootFinding?.detail).toContain("POST/PUT/DELETE/PATCH");
  });

  it("treats an Access-Control-Allow-Methods: * response as allowing mutation too", async () => {
    const findings = await corsMisconfigCheck.run(baseInput(fakeLiveForCors("*")));
    const rootFinding = findings.find((f) => f.locator?.url === "https://example.com/");
    expect(rootFinding?.id).toBe("security.cors-misconfig-mutating:/");
  });

  it("keeps the quieter informational finding when the preflight confirms only GET/HEAD are allowed", async () => {
    const findings = await corsMisconfigCheck.run(baseInput(fakeLiveForCors("GET, HEAD, OPTIONS")));
    const rootFinding = findings.find((f) => f.locator?.url === "https://example.com/");
    expect(rootFinding?.id).toBe("security.cors-misconfig-informational:/");
    expect(rootFinding?.severity).toBe(4);
  });

  it("fails closed to the informational tier when the preflight response has no Access-Control-Allow-Methods header at all", async () => {
    const findings = await corsMisconfigCheck.run(baseInput(fakeLiveForCors(undefined)));
    const rootFinding = findings.find((f) => f.locator?.url === "https://example.com/");
    expect(rootFinding?.id).toBe("security.cors-misconfig-informational:/");
  });
});

describe("deriveNextApiRoutePaths", () => {
  it("derives the URL path for a root-level route file", async () => {
    const repo = fakeRepo({ "app/api/foo/route.ts": "..." });
    expect(await deriveNextApiRoutePaths(repo)).toEqual(["/api/foo"]);
  });

  it("derives the real URL path (not a path including apps/web/app) for a monorepo-nested route file", async () => {
    const repo = fakeRepo({ "apps/web/app/api/foo/route.ts": "..." });
    expect(await deriveNextApiRoutePaths(repo)).toEqual(["/api/foo"]);
  });

  it("handles multiple nested route files and extensions", async () => {
    const repo = fakeRepo({
      "apps/web/app/api/foo/route.ts": "...",
      "apps/web/app/api/bar/route.js": "...",
      "packages/shared/index.ts": "...",
    });
    expect(await deriveNextApiRoutePaths(repo)).toEqual(expect.arrayContaining(["/api/foo", "/api/bar"]));
  });
});
