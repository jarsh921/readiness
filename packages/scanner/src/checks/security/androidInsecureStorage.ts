import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";

// iOS's equivalent (UserDefaults vs. Keychain, Realm without an
// encryptionKey) is covered separately by iosInsecureStorage.ts — kept as
// its own check rather than merged into this one since the two ecosystems
// share no code (different languages, different APIs) and are gated on
// different Ecosystem values.

const SOURCE_GLOBS = ["**/src/main/**/*.kt", "**/src/main/**/*.java", "!**/build/**"];

const SHARED_PREFS_ACQUIRE = /\bgetSharedPreferences\s*\(|PreferenceManager\.getDefaultSharedPreferences\s*\(/;
// Both the classic chain (.edit().putString(...).apply()) and the modern
// Kotlin idiom (androidx.core.content.edit's trailing-lambda extension
// function: prefs.edit { putString(...) }, no parens at all) need to
// match — found live: a real app's only SharedPreferences writes all used
// the trailing-lambda form exclusively, which the parens-only version of
// this regex missed entirely.
const SHARED_PREFS_EDIT = /\.edit\s*\(\s*\)|\.edit\s*\{/;
// Bundle.putString(...)/Intent.putExtra(...) share the same "putXxx(key,
// value)" call shape as a SharedPreferences.Editor — those are in-memory
// IPC within the app's own process, not persistent storage, and would be a
// real false positive here. Requiring SHARED_PREFS_ACQUIRE and
// SHARED_PREFS_EDIT to ALSO be present in the same file (checked
// separately below) is what disambiguates a real Editor.putString call
// from a Bundle/Intent one, since Bundle/Intent are never .edit()'d.
//
// The leading "." is optional: inside a trailing-lambda edit { ... } block,
// the Editor is the implicit receiver, so real code calls putString(...)
// with no explicit receiver/dot at all — found live, this exact form.
//
// The key argument can be a literal string OR an identifier — Kotlin code
// idiomatically declares preference keys as named constants (private const
// val KEY_AUTH_TOKEN = "auth_token") rather than inlining the literal at
// every call site; found live in a real app that did exactly this. An
// identifier match is resolved against CONST_DECL below before being
// checked for a sensitive-looking value.
//
// The identifier can also be dotted (Keys.authToken) — Kotlin commonly
// namespaces preference keys inside an object (object Keys { const val
// authToken = "auth_token" }). CONST_DECL doesn't track which namespace a
// constant is nested in, so resolution below matches on just the last path
// segment against any const declared anywhere in the file — a best-effort
// heuristic mirroring the same fix in iosInsecureStorage.ts, not real scope
// resolution.
const SENSITIVE_KEY_PUT = /\.?\bput(?:String|Int|Long|Boolean|Float)\s*\(\s*(?:["']([^"']*)["']|([A-Za-z_][\w.]*))/g;
const SENSITIVE_KEYWORDS = /(?:password|token|secret|auth|session|credential|\bpin\b|api[_-]?key|credit[_-]?card|ssn)/i;
// Kotlin `(private )?(const )?val NAME(: String)? = "value"` and Java
// `static final String NAME = "value";` — covers both languages' idiomatic
// way of naming a preference key instead of inlining it at the call site.
const CONST_DECL = /\b(?:const\s+val|val|static\s+final\s+String)\s+(\w+)\s*(?::\s*\w+\s*)?=\s*["']([^"']+)["']/g;
const ENCRYPTED_SHARED_PREFS_MARKER = /EncryptedSharedPreferences|\bMasterKey\b/;

const ROOM_COORD_PREFIX = "androidx.room:";
const SQLCIPHER_COORD = /sqlcipher/i;

export const androidInsecureStorageCheck: Check = {
  id: "security.android-insecure-storage",
  domain: "security",
  title: "insecure local data storage",
  description:
    "Checks for two well-documented Android insecure-storage patterns: a SharedPreferences key that looks sensitive (password/token/secret/auth/etc. — resolved through a named const val/static final String key constant when the call site references one, not just an inline literal) written with no EncryptedSharedPreferences anywhere in the file, and a Room database with no SQLCipher dependency present. Key-name and dependency-presence heuristics only — never inspects the actual runtime data.",
  requires: ["repo"],
  applicableEcosystems: ["gradle"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const findings: Finding[] = [];
    findings.push(...(await checkSharedPreferences(repo)));
    findings.push(...checkUnencryptedRoomDatabase(repo));

    return findings;
  },
};

async function checkSharedPreferences(repo: RepoHandle): Promise<Finding[]> {
  const files = await repo.glob(SOURCE_GLOBS);
  const findings: Finding[] = [];

  for (const file of files) {
    const content = await repo.readFile(file);
    if (!content) continue;

    if (!SHARED_PREFS_ACQUIRE.test(content)) continue;
    if (!SHARED_PREFS_EDIT.test(content)) continue;
    if (ENCRYPTED_SHARED_PREFS_MARKER.test(content)) continue;

    const constants = extractStringConstants(content);

    SENSITIVE_KEY_PUT.lastIndex = 0;
    const keys = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = SENSITIVE_KEY_PUT.exec(content))) {
      const literalKey = match[1];
      const identifierKey = match[2];
      const resolvedKey = literalKey !== undefined ? literalKey : constants.get(identifierKey?.split(".").pop() ?? identifierKey);
      if (resolvedKey !== undefined && SENSITIVE_KEYWORDS.test(resolvedKey)) keys.add(resolvedKey);
    }
    if (keys.size === 0) continue;

    findings.push({
      id: `security.android-insecure-storage:shared-preferences:${file}`,
      checkId: "security.android-insecure-storage",
      domain: "security",
      title: "sensitive-looking value stored in plain SharedPreferences",
      detail: `${file} writes to SharedPreferences with a key that looks sensitive (${[...keys].map((k) => `"${k}"`).join(", ")}), with no EncryptedSharedPreferences found anywhere in the file. Plain SharedPreferences are stored as an unencrypted XML file — readable on a rooted device or via \`adb backup\` if backups are enabled.`,
      severity: 7,
      confidence: 0.6,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Switches this SharedPreferences instance to EncryptedSharedPreferences (androidx.security:security-crypto).",
        fixAvailable: false,
        guidance:
          "Replace getSharedPreferences(...) with EncryptedSharedPreferences.create(...) using a MasterKey (androidx.security:security-crypto) for anything genuinely sensitive. If this key doesn't actually hold sensitive data despite the name, this is a false positive — rename it or dismiss this finding.",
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

function checkUnencryptedRoomDatabase(repo: RepoHandle): Finding[] {
  const usesRoom = [...repo.gradleAllCoordinates].some((c) => c.startsWith(ROOM_COORD_PREFIX));
  if (!usesRoom) return [];

  const usesSqlCipher = [...repo.gradleAllCoordinates].some((c) => SQLCIPHER_COORD.test(c));
  if (usesSqlCipher) return [];

  return [
    {
      id: "security.android-insecure-storage:room-unencrypted",
      checkId: "security.android-insecure-storage",
      domain: "security",
      title: "Room database has no encryption dependency",
      detail:
        "This app uses Room (androidx.room) with no SQLCipher dependency found. By default, a Room/SQLite database is stored unencrypted on disk — readable on a rooted device, via adb backup, or from a lost/stolen device with USB debugging enabled. Whether this matters depends entirely on what the database actually stores — a cache of public data needs no encryption at all.",
      severity: 5,
      confidence: 0.5,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "If this database stores anything sensitive, adds SQLCipher and wires it into Room's databaseBuilder via SupportFactory.",
        fixAvailable: false,
        guidance:
          'Add net.zetetic:sqlcipher-android and androidx.sqlite:sqlite (see SQLCipher\'s own Room integration docs), then pass a SupportFactory(passphrase) to Room.databaseBuilder(...).openHelperFactory(...). Only worth doing if this database actually stores sensitive data — dismiss this finding if it only holds public/cached content.',
      },
      locator: { file: "build.gradle.kts" },
    },
  ];
}
