import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";
import { scanForSecrets, type SecretMatch } from "../../secrets/patterns.js";

// local.properties/gradle.properties are included even though the default
// Android Studio template gitignores local.properties — worth scanning
// anyway as a safety net for whenever that gitignore rule was removed,
// never committed, or a CI-generated properties file got checked in by
// mistake. res/values*/strings.xml because a Google Maps/Places API key
// hardcoded there (for AndroidManifest.xml's <meta-data> tag) is one of the
// single most common real-world Android leaks.
const SOURCE_GLOBS = [
  "**/src/main/**/*.kt",
  "**/src/main/**/*.java",
  "**/src/main/res/values*/strings.xml",
  "**/gradle.properties",
  "**/local.properties",
  "!**/build/**",
];

// The separator is optional: Groovy DSL allows both `storePassword =
// "..."` and the older juxtaposition form `storePassword "..."` (a plain
// method call with a string argument, still common in legacy build.gradle
// files). Either way, this only matches a literal quoted string as the
// value — storePassword = System.getenv("...") or a Properties()-file
// lookup (the correct pattern) never has a quote immediately following, so
// those never match.
const SIGNING_CONFIG_PASSWORD = /\b(storePassword|keyPassword)\s*[=:]?\s*["']([^"']+)["']/g;

export const androidHardcodedSecretsCheck: Check = {
  id: "security.android-hardcoded-secrets",
  domain: "security",
  title: "hardcoded secret in Android app source",
  description:
    "Scans Kotlin/Java source, string resources, and gradle/local .properties files for hardcoded API keys/secrets, plus a dedicated check for a keystore signing password committed directly in build.gradle(.kts). Anything compiled into an APK/AAB is extractable by decompiling it — this isn't equivalent to a web app's server-only secrets.",
  requires: ["repo"],
  applicableEcosystems: ["gradle"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const findings: Finding[] = [];
    const files = await repo.glob(SOURCE_GLOBS);

    const seen = new Set<string>();
    for (const file of files) {
      const content = await repo.readFile(file);
      if (!content) continue;
      for (const match of scanForSecrets(content)) {
        const dedupeKey = `${match.type}:${match.redacted}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        findings.push(secretFinding(file, match));
      }
    }

    findings.push(...(await checkSigningCredentials(repo)));

    return findings;
  },
};

function secretFinding(file: string, match: SecretMatch): Finding {
  return {
    id: `security.android-hardcoded-secrets:${match.type}:${match.redacted}`,
    checkId: "security.android-hardcoded-secrets",
    domain: "security",
    title: `hardcoded secret in app source (${match.type})`,
    detail: `Found a value shaped like a ${match.type.replace(/_/g, " ")} in ${file}: ${match.redacted}. Anything compiled into an APK/AAB can be extracted by decompiling it — this isn't like a server-only web secret that never leaves your backend.`,
    severity: 9,
    confidence: match.confidence,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Moves this value out of source and into a build-time-only local.properties entry read via BuildConfig.",
      fixAvailable: false,
      guidance: `Move the real value into local.properties (gitignored by the default Android template — confirm yours still is) and expose it via a BuildConfig field: load local.properties as a Properties() in build.gradle.kts, then buildConfigField("String", "${match.envVarName}", "\\"\${theProperty}\\""). Rotate this credential if it's a live key — it's already in your git history even after you remove it from the current source. Note: a client-embedded key is still extractable from the built APK even after this move, just no longer visible to anyone browsing the repo — for a key that must stay fully secret, it needs to live server-side, not in the app at all.`,
    },
    locator: { file },
    evidence: match.redacted,
  };
}

async function checkSigningCredentials(repo: RepoHandle): Promise<Finding[]> {
  const files = await repo.glob(["**/build.gradle.kts", "**/build.gradle", "!**/build/**"]);
  const findings: Finding[] = [];

  for (const file of files) {
    const content = await repo.readFile(file);
    if (!content) continue;
    if (!/signingConfigs/.test(content)) continue;

    SIGNING_CONFIG_PASSWORD.lastIndex = 0;
    const foundFields = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = SIGNING_CONFIG_PASSWORD.exec(content))) {
      foundFields.add(match[1]);
    }
    if (foundFields.size === 0) continue;

    findings.push({
      id: `security.android-hardcoded-secrets:signing-credentials:${file}`,
      checkId: "security.android-hardcoded-secrets",
      domain: "security",
      title: "keystore signing password hardcoded in build.gradle",
      detail: `${file} has a signingConfigs block with ${[...foundFields].join(" and ")} set as a literal string. Anyone with read access to this repo (including its git history, even after the line is later removed) can extract your app-signing keystore password.`,
      severity: 10,
      confidence: 0.85,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Reads the signing password from local.properties or a CI secret instead of a literal in build.gradle.",
        fixAvailable: false,
        guidance: `Move storePassword/keyPassword out of ${file} into local.properties (gitignored) for local builds, and a CI secret env var for release builds — load whichever is present as a Properties()/System.getenv() lookup instead of a literal. If this repo has ever been public (or had outside collaborators) with the real password committed, treat the keystore as compromised: rotate it and re-sign, since a leaked signing key generally can't be swapped for an already-published Play Store listing without publishing under a new one.`,
      },
      locator: { file },
    });
  }

  return findings;
}
