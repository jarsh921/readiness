import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, PassiveSignals, RepoHandle } from "@readiness/core";
import { missingRlsCheck } from "./missingRls.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter((f) => isMatch(f, patterns) && !f.includes(".test.") && !f.includes(".spec."));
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

function baseInput(repo: RepoHandle, passiveSignals: Partial<PassiveSignals>): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ["npm"], ...passiveSignals },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("missingRlsCheck — Supabase", () => {
  it("attaches a locator pointing to the real file that calls createClient", async () => {
    const repo = fakeRepo({
      "lib/other.ts": "export const x = 1;",
      "lib/supabaseClient.ts": 'import { createClient } from "@supabase/supabase-js";\nexport const supabase = createClient(url, key);',
    });
    const findings = await missingRlsCheck.run(baseInput(repo, { hasSupabaseClient: true }));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toEqual({ file: "lib/supabaseClient.ts" });
  });

  it("omits the locator (not a fake one) when no init file can be found", async () => {
    const repo = fakeRepo({ "lib/other.ts": "export const x = 1;" });
    const findings = await missingRlsCheck.run(baseInput(repo, { hasSupabaseClient: true }));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toBeUndefined();
  });

  it("does not fire at all when policy files already exist", async () => {
    const repo = fakeRepo({
      "lib/supabaseClient.ts": 'import { createClient } from "@supabase/supabase-js";\nconst supabase = createClient(url, key);',
      "supabase/migrations/001_init.sql": "create policy ...",
    });
    const findings = await missingRlsCheck.run(baseInput(repo, { hasSupabaseClient: true }));
    expect(findings).toEqual([]);
  });

  it("finds Supabase policy files nested under a monorepo app directory, not just at the scanned root", async () => {
    const repo = fakeRepo({
      "apps/web/lib/supabaseClient.ts": 'import { createClient } from "@supabase/supabase-js";\nconst supabase = createClient(url, key);',
      "apps/web/supabase/migrations/001_init.sql": "create policy ...",
    });
    const findings = await missingRlsCheck.run(baseInput(repo, { hasSupabaseClient: true }));
    expect(findings).toEqual([]);
  });
});

describe("missingRlsCheck — Firebase", () => {
  it("attaches a locator pointing to the real file that calls initializeApp", async () => {
    const repo = fakeRepo({
      "lib/other.ts": "export const x = 1;",
      "lib/firebase.ts": 'import { initializeApp } from "firebase/app";\nexport const app = initializeApp(config);',
    });
    const findings = await missingRlsCheck.run(baseInput(repo, { hasFirebaseClient: true }));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toEqual({ file: "lib/firebase.ts" });
  });

  it("does not mistake a file that merely mentions firebase for the real init file", async () => {
    const repo = fakeRepo({
      "lib/notes.ts": '// TODO: migrate away from firebase\nexport const placeholder = true;',
      "lib/admin.ts": 'import admin from "firebase-admin";\nadmin.initializeApp();',
    });
    const findings = await missingRlsCheck.run(baseInput(repo, { hasFirebaseClient: true }));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator).toEqual({ file: "lib/admin.ts" });
  });

  it("finds firestore.rules nested under a monorepo app directory, not just at the scanned root", async () => {
    const repo = fakeRepo({
      "apps/web/lib/firebase.ts": 'import { initializeApp } from "firebase/app";\nconst app = initializeApp(config);',
      "apps/web/firestore.rules": "rules_version = '2';",
    });
    const findings = await missingRlsCheck.run(baseInput(repo, { hasFirebaseClient: true }));
    expect(findings).toEqual([]);
  });
});

describe("missingRlsCheck — no signals", () => {
  it("returns [] when neither Supabase nor Firebase is detected", async () => {
    const repo = fakeRepo({});
    const findings = await missingRlsCheck.run(baseInput(repo, {}));
    expect(findings).toEqual([]);
  });
});
