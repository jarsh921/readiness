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
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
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

  it("does not flag fetch(...) whose timeout marker sits outside the fixed ±2-line window, inside a longer inline options object — regression for a real false positive found live against mov-eax-eax/dsh-token-anxiety", async () => {
    const repo = fakeRepo({
      "lib/client.js": [
        "function explain() {",
        "  var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;",
        "  var fetTimer = ctrl ? setTimeout(function () { ctrl.abort(); }, 70000) : null;",
        "  function clearFet() { if (fetTimer !== null) { clearTimeout(fetTimer); fetTimer = null; } }",
        "  return fetch('/token-anxiety/explain', {",
        "    method: 'POST',",
        "    headers: { 'Content-Type': 'application/json' },",
        "    body: JSON.stringify({ sessionId: sessionId, task: task }),",
        "    signal: ctrl ? ctrl.signal : undefined,",
        "  });",
        "}",
      ].join("\n"),
    });
    const findings = await externalCallTimeoutsCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("still flags fetch(url, {...}) when the inline options object genuinely has no timeout marker anywhere in it", async () => {
    const repo = fakeRepo({
      "lib/client.js": ["function explain() {", "  return fetch('/token-anxiety/explain', {", "    method: 'POST',", "    headers: { 'Content-Type': 'application/json' },", "  });", "}"].join(
        "\n",
      ),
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
