import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { errorBoundaryCheck } from "./errorBoundary.js";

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

function baseInput(repo: RepoHandle, detectedFramework: "next" | "unknown" = "next"): CheckInput {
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

describe("errorBoundaryCheck", () => {
  it("flags a Next.js app with no app/error.tsx at the repo root", async () => {
    const repo = fakeRepo({ "app/page.tsx": "export default function Home() {}" });
    const findings = await errorBoundaryCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("reliability.missing-error-boundary:next");
  });

  it("returns [] when app/error.tsx exists at the repo root", async () => {
    const repo = fakeRepo({ "app/page.tsx": "...", "app/error.tsx": "export default function Error() {}" });
    const findings = await errorBoundaryCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("finds a nested error.tsx when the scanned root is a monorepo, not the app itself", async () => {
    const repo = fakeRepo({
      "apps/web/app/page.tsx": "export default function Home() {}",
      "apps/web/app/error.tsx": "export default function Error() {}",
      "packages/shared/index.ts": "export const x = 1;",
    });
    const findings = await errorBoundaryCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("still flags a monorepo when the nested app really has no error.tsx", async () => {
    const repo = fakeRepo({
      "apps/web/app/page.tsx": "export default function Home() {}",
      "packages/shared/index.ts": "export const x = 1;",
    });
    const findings = await errorBoundaryCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe("reliability.missing-error-boundary:next");
  });

  it("falls back to the generic *ErrorBoundary* search for non-Next.js apps", async () => {
    const repo = fakeRepo({ "src/components/MyErrorBoundary.tsx": "..." });
    const findings = await errorBoundaryCheck.run(baseInput(repo, "unknown"));
    expect(findings).toEqual([]);
  });
});
