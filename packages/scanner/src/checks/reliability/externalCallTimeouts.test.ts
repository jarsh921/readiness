import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, Ecosystem, RepoHandle } from "@readiness/core";
import { externalCallTimeoutsCheck } from "./externalCallTimeouts.js";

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
  };
}

function baseInput(repo: RepoHandle, ecosystems: Ecosystem[] = ["npm"]): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ecosystems, detectedFramework: "unknown" },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("externalCallTimeoutsCheck", () => {
  it("flags a bare fetch() call with no timeout marker nearby", async () => {
    const repo = fakeRepo({ "lib/api.ts": 'export async function getUsers() {\n  return fetch("https://api.example.com/users");\n}\n' });
    const findings = await externalCallTimeoutsCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toEqual({ file: "lib/api.ts", line: 2 });
  });

  it("does not flag fetch(...) with an AbortController signal nearby", async () => {
    const repo = fakeRepo({
      "lib/api.ts": 'export async function getUsers() {\n  return fetch(url, { signal: AbortSignal.timeout(5000) });\n}\n',
    });
    const findings = await externalCallTimeoutsCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("does not flag the literal text 'fetch(' when it only appears inside a string literal, not as a real call", async () => {
    // Regression: a description string like this checker's own
    // `description` field ("Heuristic grep for fetch()/axios()...")
    // previously matched the callSite regex against itself, since the
    // regex only checked for the raw token "fetch(" without regard to
    // whether it was inside quotes.
    const repo = fakeRepo({
      "lib/note.ts": 'export const NOTE = "Heuristic grep for fetch()/axios()/requests./httpx. call sites with no nearby timeout marker.";\n',
    });
    const findings = await externalCallTimeoutsCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("still flags a real fetch() call on a line that also contains an unrelated string literal", async () => {
    const repo = fakeRepo({
      "lib/api.ts": 'export async function getUsers() {\n  return fetch("https://api.example.com/users", { headers: { "x-note": "no timeout here" } });\n}\n',
    });
    const findings = await externalCallTimeoutsCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
  });

  it("flags a bare requests.get() call for pip with no timeout kwarg", async () => {
    const repo = fakeRepo({ "service.py": "def get_users():\n    return requests.get('https://api.example.com/users')\n" });
    const findings = await externalCallTimeoutsCheck.run(baseInput(repo, ["pip"]));
    expect(findings).toHaveLength(1);
  });
});
