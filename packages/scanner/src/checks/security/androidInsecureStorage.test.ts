import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { androidInsecureStorageCheck } from "./androidInsecureStorage.js";

function fakeRepo(files: Record<string, string>, gradleAllCoordinates: Set<string> = new Set()): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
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
      passiveSignals: { detectedEcosystems: ["gradle"] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("androidInsecureStorageCheck — SharedPreferences", () => {
  it("flags a sensitive-looking key written to plain SharedPreferences", async () => {
    const content = `
      class TokenStore(context: Context) {
        private val prefs = context.getSharedPreferences("app_prefs", Context.MODE_PRIVATE)
        fun save(token: String) {
          val editor = prefs.edit()
          editor.putString("auth_token", token)
          editor.apply()
        }
      }
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/TokenStore.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    const finding = findings.find((f) => f.id.includes("shared-preferences"));
    expect(finding).toBeDefined();
    expect(finding?.detail).toContain("auth_token");
  });

  it("flags the modern androidx.core.content.edit trailing-lambda idiom (prefs.edit { putString(...) }, no parens) — regression: found live, a real app's only SharedPreferences writes all used this form exclusively and the parens-only .edit() regex missed every one of them", async () => {
    const content = `
      object AuthManager {
        fun saveToken(context: Context, token: String) {
          context.getSharedPreferences("auth", Context.MODE_PRIVATE).edit {
            putString("auth_token", token)
          }
        }
      }
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/AuthManager.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("shared-preferences"))).toBe(true);
  });

  it("resolves a named key constant (const val KEY_X = \"...\") instead of only matching an inline literal — regression: found live in a real app that named every preference key as a constant, which the literal-only regex couldn't see through", async () => {
    const content = `
      object AuthManager {
        private const val PREFS_NAME = "auth"
        private const val KEY_AUTH_TOKEN = "auth_token"

        fun saveToken(context: Context, token: String) {
          context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit {
            putString(KEY_AUTH_TOKEN, token)
          }
        }
      }
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/AuthManager.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    const finding = findings.find((f) => f.id.includes("shared-preferences"));
    expect(finding).toBeDefined();
    expect(finding?.detail).toContain("auth_token");
  });

  it("resolves a namespaced key constant (Keys.authToken) referenced via dotted access, not just a bare identifier — mirrors a real gap found live in iosInsecureStorage.ts against duckduckgo/iOS", async () => {
    const content = `
      object Keys {
        const val authToken = "auth_token"
      }
      object AuthManager {
        fun saveToken(context: Context, token: String) {
          context.getSharedPreferences("auth", Context.MODE_PRIVATE).edit {
            putString(Keys.authToken, token)
          }
        }
      }
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/AuthManager.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    const finding = findings.find((f) => f.id.includes("shared-preferences"));
    expect(finding).toBeDefined();
    expect(finding?.detail).toContain("auth_token");
  });

  it("does not flag a named key constant that resolves to a non-sensitive value (e.g. a plain user id)", async () => {
    const content = `
      object AuthManager {
        private const val PREFS_NAME = "auth"
        private const val KEY_USER_ID = "user_id"

        fun saveUserId(context: Context, userId: String) {
          context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit {
            putString(KEY_USER_ID, userId)
          }
        }
      }
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/AuthManager.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("shared-preferences"))).toBe(false);
  });

  it("does not flag when EncryptedSharedPreferences is used", async () => {
    const content = `
      val masterKey = MasterKey.Builder(context).build()
      val prefs = EncryptedSharedPreferences.create(context, "secure_prefs", masterKey, ...)
      val editor = prefs.edit()
      editor.putString("auth_token", token)
      editor.apply()
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/TokenStore.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("shared-preferences"))).toBe(false);
  });

  it("does not flag a non-sensitive key (e.g. UI theme preference)", async () => {
    const content = `
      val prefs = context.getSharedPreferences("app_prefs", Context.MODE_PRIVATE)
      val editor = prefs.edit()
      editor.putString("theme", "dark")
      editor.apply()
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/Settings.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("shared-preferences"))).toBe(false);
  });

  it("does not flag a Bundle.putString with a sensitive-looking key — that's in-memory IPC within the app, not persistent storage, and Bundles are never .edit()'d", async () => {
    const content = `
      fun navigateToProfile(token: String) {
        val bundle = Bundle()
        bundle.putString("auth_token", token)
        findNavController().navigate(R.id.profileFragment, bundle)
      }
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/Nav.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("shared-preferences"))).toBe(false);
  });

  it("does not flag Intent.putExtra with a sensitive-looking key for the same reason", async () => {
    const content = `
      fun openDetail(sessionToken: String) {
        val intent = Intent(this, DetailActivity::class.java)
        intent.putExtra("session_token", sessionToken)
        startActivity(intent)
      }
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/Nav.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("shared-preferences"))).toBe(false);
  });

  it("does not flag SharedPreferences usage with no sensitive-looking key at all", async () => {
    const content = `
      val prefs = context.getSharedPreferences("app_prefs", Context.MODE_PRIVATE)
      val editor = prefs.edit()
      editor.putBoolean("has_seen_onboarding", true)
      editor.apply()
    `;
    const repo = fakeRepo({ "app/src/main/kotlin/Onboarding.kt": content });
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("shared-preferences"))).toBe(false);
  });
});

describe("androidInsecureStorageCheck — Room database encryption", () => {
  it("flags Room usage with no SQLCipher dependency", async () => {
    const repo = fakeRepo({}, new Set(["androidx.room:room-runtime", "androidx.room:room-ktx"]));
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id === "security.android-insecure-storage:room-unencrypted")).toBe(true);
  });

  it("does not flag when SQLCipher is also a dependency", async () => {
    const repo = fakeRepo({}, new Set(["androidx.room:room-runtime", "net.zetetic:sqlcipher-android"]));
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id === "security.android-insecure-storage:room-unencrypted")).toBe(false);
  });

  it("does not flag when Room isn't used at all", async () => {
    const repo = fakeRepo({}, new Set(["androidx.core:core-ktx"]));
    const findings = await androidInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id === "security.android-insecure-storage:room-unencrypted")).toBe(false);
  });
});

describe("androidInsecureStorageCheck — no repo", () => {
  it("returns [] when there is no repo target", async () => {
    const findings = await androidInsecureStorageCheck.run({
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
