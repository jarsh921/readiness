import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { androidHardcodedSecretsCheck } from "./androidHardcodedSecrets.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      // Split positive/negative and apply real "matches any positive AND
      // matches no negative" glob semantics — micromatch's own isMatch(str,
      // patterns[]) does NOT subtract negations when they're mixed into one
      // array with positive patterns (a lone "!**/build/**" independently
      // evaluates true for any path outside build/, which then ORs into a
      // match for virtually everything) — confirmed directly against
      // micromatch before writing this workaround.
      const positive = patterns.filter((p) => !p.startsWith("!"));
      const negative = patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
      return Object.keys(files).filter((f) => positive.some((p) => isMatch(f, p)) && !negative.some((p) => isMatch(f, p)));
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

const STRIPE_KEY = "sk_live_" + "a".repeat(24);
const GOOGLE_KEY = "AIza" + "B".repeat(35);

describe("androidHardcodedSecretsCheck — source scanning", () => {
  it("flags a known-pattern secret (Stripe live key) hardcoded in a Kotlin file", async () => {
    const repo = fakeRepo({
      "app/src/main/kotlin/com/example/Api.kt": `const val STRIPE_KEY = "${STRIPE_KEY}"`,
    });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toContain("stripe_live_secret_key");
    expect(findings[0].locator).toEqual({ file: "app/src/main/kotlin/com/example/Api.kt" });
    expect(findings[0].evidence).not.toContain(STRIPE_KEY); // must be redacted, never the full value
  });

  it("flags a Google API key hardcoded in strings.xml — a very common real-world Android leak (Maps/Places key)", async () => {
    const repo = fakeRepo({
      "app/src/main/res/values/strings.xml": `<resources><string name="maps_api_key">${GOOGLE_KEY}</string></resources>`,
    });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("google_api_key"))).toBe(true);
  });

  it("flags a secret in local.properties even though it's normally gitignored — a safety net for when it isn't", async () => {
    const repo = fakeRepo({ "local.properties": `MAPS_API_KEY=${GOOGLE_KEY}\n` });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("google_api_key"))).toBe(true);
  });

  it("does not flag Java source with no secrets present", async () => {
    const repo = fakeRepo({ "app/src/main/java/com/example/Main.java": "public class Main { void run() {} }" });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("only scans src/main — a secret in a test-only file (src/test) is not real shipped app code", async () => {
    const repo = fakeRepo({
      "app/src/test/kotlin/ApiTest.kt": `const val STRIPE_KEY = "${STRIPE_KEY}"`,
    });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });

  it("dedupes the same secret value found in two different files, keeping only the first", async () => {
    const repo = fakeRepo({
      "app/src/main/kotlin/A.kt": `const val KEY = "${STRIPE_KEY}"`,
      "app/src/main/kotlin/B.kt": `const val KEY_COPY = "${STRIPE_KEY}"`,
    });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings.filter((f) => f.id.includes("stripe_live_secret_key"))).toHaveLength(1);
  });
});

describe("androidHardcodedSecretsCheck — keystore signing credentials", () => {
  it("flags a literal storePassword inside a signingConfigs block", async () => {
    const content = `
      android {
        signingConfigs {
          release {
            storeFile file("release.keystore")
            storePassword "hunter2"
            keyAlias "release"
            keyPassword "hunter2"
          }
        }
      }
    `;
    const repo = fakeRepo({ "app/build.gradle": content });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    const finding = findings.find((f) => f.id.includes("signing-credentials"));
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe(10);
    expect(finding?.detail).toContain("storePassword");
    expect(finding?.detail).toContain("keyPassword");
    expect(finding?.detail).not.toContain("hunter2"); // never leak the actual password value
  });

  it("does not flag when the password is read from an environment variable", async () => {
    const content = `
      signingConfigs {
        release {
          storePassword = System.getenv("KEYSTORE_PASSWORD")
          keyPassword = System.getenv("KEY_PASSWORD")
        }
      }
    `;
    const repo = fakeRepo({ "app/build.gradle.kts": content });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("signing-credentials"))).toBe(false);
  });

  it("does not flag when the password is read from a loaded Properties file", async () => {
    const content = `
      signingConfigs {
        release {
          storePassword = keystoreProperties["storePassword"] as String
        }
      }
    `;
    const repo = fakeRepo({ "app/build.gradle.kts": content });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("signing-credentials"))).toBe(false);
  });

  it("does not flag a build.gradle with no signingConfigs block at all", async () => {
    const repo = fakeRepo({ "app/build.gradle.kts": 'dependencies {\n    implementation("androidx.core:core-ktx:1.13.1")\n}\n' });
    const findings = await androidHardcodedSecretsCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("signing-credentials"))).toBe(false);
  });
});

describe("androidHardcodedSecretsCheck — no repo", () => {
  it("returns [] when there is no repo target", async () => {
    const findings = await androidHardcodedSecretsCheck.run({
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
