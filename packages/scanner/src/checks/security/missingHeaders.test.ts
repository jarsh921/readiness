import { describe, it, expect } from "vitest";
import type { CheckInput, LiveHandle, RepoHandle } from "@readiness/core";
import { missingHeadersCheck } from "./missingHeaders.js";

function fakeLive(headers: Record<string, string>): LiveHandle {
  return {
    baseUrl: "https://example.com",
    async fetchPage() {
      return { status: 200, headers: new Headers(headers), body: "" };
    },
    crawlResult: { pages: [], brokenLinks: [], forms: [], accessibilityViolations: [], consoleErrors: [] },
  };
}

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob() {
      return [];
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

function baseInput(live: LiveHandle, detectedFramework?: "next" | "unknown", repo?: RepoHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: false },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: [], detectedFramework },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    live,
    repo,
  };
}

const ALL_HEADERS = {
  "content-security-policy": "default-src 'self'",
  "strict-transport-security": "max-age=63072000",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=()",
};

describe("missingHeadersCheck", () => {
  it("finds nothing when every recommended header, including Permissions-Policy, is present", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive(ALL_HEADERS)));
    expect(findings).toEqual([]);
  });

  it("flags a missing Permissions-Policy header on its own, at a low severity — not the same as missing everything", async () => {
    const { "permissions-policy": _omit, ...rest } = ALL_HEADERS;
    const findings = await missingHeadersCheck.run(baseInput(fakeLive(rest)));
    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toContain("Permissions-Policy");
    expect(findings[0].severity).toBe(3);
  });

  it("lists every missing header together when several are absent, at the worst (CSP-driven) severity", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({})));
    expect(findings).toHaveLength(1);
    expect(findings[0].detail).toContain("Content-Security-Policy");
    expect(findings[0].detail).toContain("Permissions-Policy");
    expect(findings[0].severity).toBe(8);
  });

  it("scales severity to the worst missing header, not the count — missing only X-Frame-Options outranks missing only Permissions-Policy", async () => {
    const { "x-frame-options": _omit, ...rest } = ALL_HEADERS;
    const findings = await missingHeadersCheck.run(baseInput(fakeLive(rest)));
    expect(findings[0].severity).toBe(7);
  });

  it("claims a real auto-fix (green) only when Next.js is detected", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({}), "next"));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].remediation.guidance).toContain("next.config.js");
  });

  it("does not claim an auto-fix for a non-Next.js stack with no known repo config — regression for a real complaint: a Vite + React SPA on nginx was told to run --fix to edit a next.config.js that would never exist for that stack", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({})));
    expect(findings[0].remediationTier).toBe("yellow");
    expect(findings[0].remediation.fixAvailable).toBe(false);
    expect(findings[0].remediation.guidance).not.toContain("next.config.js");
  });

  it("gives concrete nginx and Apache header snippets for the no-known-platform case", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({})));
    expect(findings[0].remediation.guidance).toContain("add_header Content-Security-Policy");
    expect(findings[0].remediation.guidance).toContain("Header always set Content-Security-Policy");
  });

  it("claims a real auto-fix (green) when netlify.toml is found in the repo", async () => {
    const repo = fakeRepo({ "netlify.toml": "[build]\n" });
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({}), undefined, repo));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].remediation.guidance).toContain("_headers");
  });

  it("claims a real auto-fix (green) when vercel.json is found in the repo", async () => {
    const repo = fakeRepo({ "vercel.json": "{}" });
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({}), undefined, repo));
    expect(findings[0].remediationTier).toBe("green");
    expect(findings[0].remediation.fixAvailable).toBe(true);
    expect(findings[0].remediation.guidance).toContain("vercel.json");
  });

  it("prefers Next.js detection over repo-based Netlify/Vercel config when both are somehow present", async () => {
    const repo = fakeRepo({ "netlify.toml": "[build]\n", "vercel.json": "{}" });
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({}), "next", repo));
    expect(findings[0].remediation.guidance).toContain("next.config.js");
  });

  it("stays yellow/generic when no repo was provided at all (URL-only scan)", async () => {
    const findings = await missingHeadersCheck.run(baseInput(fakeLive({}), undefined, undefined));
    expect(findings[0].remediationTier).toBe("yellow");
    expect(findings[0].remediation.fixAvailable).toBe(false);
  });
});
