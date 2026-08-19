import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";

// Android's equivalent (SharedPreferences vs. EncryptedSharedPreferences,
// Room without SQLCipher) is covered separately by androidInsecureStorage.ts.

const SOURCE_GLOBS = ["**/*.swift", "!**/*Tests.swift", "!**/*UITests.swift", "!**/Pods/**", "!**/.build/**", "!**/DerivedData/**"];

// A bare mention of the UserDefaults type is enough to gate which files get
// scanned below — it doesn't by itself produce a finding, so it's safe to
// be broad here. Narrower forms (UserDefaults(...), UserDefaults.standard)
// missed a real file live: duckduckgo/iOS's PrivacyUserDefaults.swift only
// ever references UserDefaults.app, a custom shared-instance accessor
// (like .standard, but for an app group) that neither form matches.
const USER_DEFAULTS_MARKER = /\bUserDefaults\b/;
// Any Keychain wrapper (KeychainAccess, KeychainWrapper, KeychainItem, a
// custom KeychainQuery type) OR the raw Security framework calls, in case
// the app rolled its own thin wrapper instead of a named library.
const KEYCHAIN_MARKER = /\bKeychain(?:Access|Wrapper|Item|Query|Helper|Manager|Service)?\b|SecItemAdd|SecItemUpdate|kSecClass/;

// UserDefaults.set(_:forKey:) is idiomatically unambiguous in Swift —
// unlike Android's Bundle.putString/Intent.putExtra sharing the EXACT same
// method name as SharedPreferences.Editor.putString, Swift's other
// "set with a key" APIs use different method names (NSCoder's
// encode(_:forKey:), NSCache's setObject(_:forKey:)), so this doesn't need
// as strict a corroborating-signal requirement — still gated on
// USER_DEFAULTS_MARKER being present in the same file as a sanity check.
//
// The key argument can be a literal string OR an identifier — Swift code
// idiomatically declares preference keys as named constants (private let
// kAuthTokenKey = "authToken") rather than inlining the literal at every
// call site. An identifier match is resolved against CONST_DECL below
// before being checked for a sensitive-looking value.
//
// The identifier can also be dotted (Keys.authToken) — real apps commonly
// namespace their UserDefaults keys inside an enum/struct (enum Keys {
// static let authToken = "authToken" }), found live in duckduckgo/iOS
// (Keys.authentication, Keys.autofillCredentialsEnabled). CONST_DECL
// doesn't track which namespace a constant is nested in, so resolution
// below matches on just the last path segment (authToken) against any
// const declared anywhere in the file — a best-effort heuristic, not real
// scope resolution.
const USER_DEFAULTS_SET = /\.set\s*\([^,]+,\s*forKey:\s*(?:["']([^"']*)["']|([A-Za-z_][\w.]*))\s*\)/g;
// SwiftUI's @AppStorage(key) property wrapper is backed by UserDefaults
// under the hood — same risk, different call shape (no .set(forKey:) at
// all, the key is the wrapper's own argument).
const APP_STORAGE = /@AppStorage\s*\(\s*["']([^"']*)["']/g;
const SENSITIVE_KEYWORDS = /(?:password|token|secret|auth|session|credential|\bpin\b|api[_-]?key|credit[_-]?card|ssn)/i;
// Swift `(private )?let/var NAME(: String)? = "value"` — covers both
// stored-property and local-constant key declarations.
const CONST_DECL = /\b(?:let|var)\s+(\w+)\s*(?::\s*\w+\s*)?=\s*["']([^"']+)["']/g;

const REALM_COORD = /realm/i;
const ENCRYPTION_KEY_MARKER = /encryptionKey/;

export const iosInsecureStorageCheck: Check = {
  id: "security.ios-insecure-storage",
  domain: "security",
  title: "insecure local data storage",
  description:
    "Checks for two well-documented iOS insecure-storage patterns: a UserDefaults/@AppStorage key that looks sensitive (password/token/secret/auth/etc. — resolved through a named let/var key constant when the call site references one, not just an inline literal) written with no Keychain usage anywhere in the file, and Realm used with no encryptionKey configured. Key-name and dependency-presence heuristics only — never inspects the actual runtime data.",
  requires: ["repo"],
  applicableEcosystems: ["ios"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const findings: Finding[] = [];
    findings.push(...(await checkUserDefaults(repo)));
    findings.push(...(await checkUnencryptedRealm(repo)));

    return findings;
  },
};

async function checkUserDefaults(repo: RepoHandle): Promise<Finding[]> {
  const files = await repo.glob(SOURCE_GLOBS);
  const findings: Finding[] = [];

  for (const file of files) {
    const content = await repo.readFile(file);
    if (!content) continue;

    const usesAppStorage = /@AppStorage\s*\(/.test(content);
    if (!USER_DEFAULTS_MARKER.test(content) && !usesAppStorage) continue;
    if (KEYCHAIN_MARKER.test(content)) continue;

    const constants = extractStringConstants(content);
    const keys = new Set<string>();

    USER_DEFAULTS_SET.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = USER_DEFAULTS_SET.exec(content))) {
      const literalKey = match[1];
      const identifierKey = match[2];
      const resolvedKey = literalKey !== undefined ? literalKey : constants.get(identifierKey?.split(".").pop() ?? identifierKey);
      if (resolvedKey !== undefined && SENSITIVE_KEYWORDS.test(resolvedKey)) keys.add(resolvedKey);
    }

    APP_STORAGE.lastIndex = 0;
    while ((match = APP_STORAGE.exec(content))) {
      if (SENSITIVE_KEYWORDS.test(match[1])) keys.add(match[1]);
    }

    if (keys.size === 0) continue;

    findings.push({
      id: `security.ios-insecure-storage:user-defaults:${file}`,
      checkId: "security.ios-insecure-storage",
      domain: "security",
      title: "sensitive-looking value stored in plain UserDefaults",
      detail: `${file} writes to UserDefaults (or @AppStorage) with a key that looks sensitive (${[...keys].map((k) => `"${k}"`).join(", ")}), with no Keychain usage found anywhere in the file. UserDefaults is stored as an unencrypted plist file — readable on a jailbroken device or from an unencrypted device backup.`,
      severity: 7,
      confidence: 0.6,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Moves this value to the Keychain instead of UserDefaults.",
        fixAvailable: false,
        guidance:
          "Store the real value in the Keychain (via KeychainAccess, or the raw Security framework's SecItemAdd/SecItemCopyMatching) for anything genuinely sensitive. If this key doesn't actually hold sensitive data despite the name, this is a false positive — rename it or dismiss this finding.",
      },
      locator: { file },
    });
  }

  return findings;
}

function extractStringConstants(content: string): Map<string, string> {
  const constants = new Map<string, string>();
  CONST_DECL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CONST_DECL.exec(content))) {
    constants.set(match[1], match[2]);
  }
  return constants;
}

async function checkUnencryptedRealm(repo: RepoHandle): Promise<Finding[]> {
  const usesRealm = [...repo.iosAllCoordinates].some((c) => REALM_COORD.test(c));
  if (!usesRealm) return [];

  const files = await repo.glob(SOURCE_GLOBS);
  for (const file of files) {
    const content = await repo.readFile(file);
    if (content && ENCRYPTION_KEY_MARKER.test(content)) return []; // configured somewhere, don't second-guess where
  }

  return [
    {
      id: "security.ios-insecure-storage:realm-unencrypted",
      checkId: "security.ios-insecure-storage",
      domain: "security",
      title: "Realm database has no encryption key configured",
      detail:
        "This app depends on Realm with no encryptionKey found anywhere in source. By default, a Realm database file is stored unencrypted on disk — readable on a jailbroken device or from an unencrypted device backup. Whether this matters depends entirely on what the database actually stores — a cache of public data needs no encryption at all.",
      severity: 5,
      confidence: 0.5,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "If this database stores anything sensitive, sets Realm.Configuration's encryptionKey and stores the key in the Keychain.",
        fixAvailable: false,
        guidance:
          "Generate a random 64-byte key, store it in the Keychain (never hardcoded), and pass it as Realm.Configuration(encryptionKey: key).defaultConfiguration. Only worth doing if this database actually stores sensitive data — dismiss this finding if it only holds public/cached content.",
      },
      locator: { file: "Package.resolved" },
    },
  ];
}
