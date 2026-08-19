import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { iosInsecureStorageCheck } from "./iosInsecureStorage.js";

function fakeRepo(files: Record<string, string>, iosAllCoordinates: Set<string> = new Set()): RepoHandle {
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
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates,
  };
}

function baseInput(repo: RepoHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ["ios"] },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("iosInsecureStorageCheck — UserDefaults", () => {
  it("flags a sensitive-looking key written to plain UserDefaults", async () => {
    const content = `
      class TokenStore {
        func save(token: String) {
          UserDefaults.standard.set(token, forKey: "authToken")
        }
      }
    `;
    const repo = fakeRepo({ "Sources/TokenStore.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    const finding = findings.find((f) => f.id.includes("user-defaults"));
    expect(finding).toBeDefined();
    expect(finding?.detail).toContain("authToken");
  });

  it("resolves a named key constant (let kAuthTokenKey = \"...\") instead of only matching an inline literal", async () => {
    const content = `
      private let kAuthTokenKey = "authToken"
      class TokenStore {
        func save(token: String) {
          UserDefaults.standard.set(token, forKey: kAuthTokenKey)
        }
      }
    `;
    const repo = fakeRepo({ "Sources/TokenStore.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    const finding = findings.find((f) => f.id.includes("user-defaults"));
    expect(finding).toBeDefined();
    expect(finding?.detail).toContain("authToken");
  });

  it("resolves a namespaced key constant (Keys.authentication) accessed through a custom shared-instance accessor (UserDefaults.app, not .standard) — regression for two real gaps found live against duckduckgo/iOS's PrivacyUserDefaults.swift", async () => {
    const content = `
      public class PrivacyUserDefaults {
        private struct Keys {
          static let authentication = "com.duckduckgo.privacy.authentication"
        }
        private var userDefaults: UserDefaults {
          return UserDefaults.app
        }
        public var authenticationEnabled: Bool {
          set(newValue) {
            userDefaults.set(newValue, forKey: Keys.authentication)
          }
        }
      }
    `;
    const repo = fakeRepo({ "Sources/PrivacyUserDefaults.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    const finding = findings.find((f) => f.id.includes("user-defaults"));
    expect(finding).toBeDefined();
    expect(finding?.detail).toContain("authentication");
  });

  it("flags a sensitive-looking @AppStorage key", async () => {
    const content = `
      struct SettingsView: View {
        @AppStorage("authToken") var authToken: String = ""
      }
    `;
    const repo = fakeRepo({ "Sources/SettingsView.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("user-defaults"))).toBe(true);
  });

  it("does not flag when a Keychain wrapper is used in the same file", async () => {
    const content = `
      class TokenStore {
        func save(token: String) {
          UserDefaults.standard.set(token, forKey: "authToken")
          KeychainAccess.save(token, forKey: "authToken")
        }
      }
    `;
    const repo = fakeRepo({ "Sources/TokenStore.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("user-defaults"))).toBe(false);
  });

  it("does not flag a non-sensitive key (e.g. UI theme preference)", async () => {
    const content = `UserDefaults.standard.set("dark", forKey: "theme")`;
    const repo = fakeRepo({ "Sources/Settings.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("user-defaults"))).toBe(false);
  });

  it("does not flag NSCoder's encode(forKey:) — a different method name, not UserDefaults.set", async () => {
    const content = `
      class Session: NSObject, NSCoding {
        func encode(with coder: NSCoder) {
          coder.encode(authToken, forKey: "authToken")
        }
      }
    `;
    const repo = fakeRepo({ "Sources/Session.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("user-defaults"))).toBe(false);
  });

  it("does not flag UserDefaults usage with no sensitive-looking key at all", async () => {
    const content = `UserDefaults.standard.set(true, forKey: "hasSeenOnboarding")`;
    const repo = fakeRepo({ "Sources/Onboarding.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id.includes("user-defaults"))).toBe(false);
  });

  it("does not scan test files", async () => {
    const content = `UserDefaults.standard.set("secret", forKey: "authToken")`;
    const repo = fakeRepo({ "Tests/TokenStoreTests.swift": content });
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings).toEqual([]);
  });
});

describe("iosInsecureStorageCheck — Realm encryption", () => {
  it("flags Realm usage with no encryptionKey found anywhere in source", async () => {
    const repo = fakeRepo({ "Sources/Database.swift": "let realm = try! Realm()" }, new Set(["github.com/realm/realm-swift"]));
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id === "security.ios-insecure-storage:realm-unencrypted")).toBe(true);
  });

  it("does not flag when encryptionKey is configured somewhere in source", async () => {
    const content = `
      var config = Realm.Configuration()
      config.encryptionKey = getKeyFromKeychain()
    `;
    const repo = fakeRepo({ "Sources/Database.swift": content }, new Set(["github.com/realm/realm-swift"]));
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id === "security.ios-insecure-storage:realm-unencrypted")).toBe(false);
  });

  it("does not flag when Realm isn't used at all", async () => {
    const repo = fakeRepo({}, new Set(["github.com/apple/swift-nio"]));
    const findings = await iosInsecureStorageCheck.run(baseInput(repo));
    expect(findings.some((f) => f.id === "security.ios-insecure-storage:realm-unencrypted")).toBe(false);
  });
});

describe("iosInsecureStorageCheck — no repo", () => {
  it("returns [] when there is no repo target", async () => {
    const findings = await iosInsecureStorageCheck.run({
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
