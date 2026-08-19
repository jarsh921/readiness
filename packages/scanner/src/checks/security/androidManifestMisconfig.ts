import type { Check, CheckInput, Finding } from "@readiness/core";
import { XMLParser } from "fast-xml-parser";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseAttributeValue: false });

const EXPORTED_COMPONENT_TAGS = ["activity", "activity-alias", "service", "receiver"] as const;

/**
 * Scans app/src/main/AndroidManifest.xml — deliberately ONLY the main
 * source set, not src/debug or src/<flavor> overlays, which commonly (and
 * correctly) set debuggable/exported differently for non-release builds;
 * flagging those would be flagging intentional, safe behavior.
 *
 * Every check here only acts on an EXPLICIT attribute value, never an
 * implicit/omitted-attribute default. Android's real default for
 * android:exported depends on targetSdk and whether the component has an
 * intent-filter — modeling that correctly requires knowing the app's
 * targetSdk and reading it out of build.gradle(.kts), which this doesn't
 * attempt. Precision over completeness: an omitted attribute is never
 * flagged, only a real, explicit misconfiguration in the source.
 */
export const androidManifestMisconfigCheck: Check = {
  id: "security.android-manifest-misconfig",
  domain: "security",
  title: "AndroidManifest.xml security misconfiguration",
  description:
    "Checks app/src/main/AndroidManifest.xml for common, well-documented Android security misconfigurations: allowBackup left enabled, debuggable hardcoded true, cleartext traffic allowed, and exported components (activities/services/receivers/providers) with no permission guard. Only acts on explicit attribute values, never an omitted-attribute implicit default.",
  requires: ["repo"],
  applicableEcosystems: ["gradle"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const manifestFiles = await repo.glob(["**/src/main/AndroidManifest.xml"]);
    const findings: Finding[] = [];

    for (const file of manifestFiles) {
      const raw = await repo.readFile(file);
      if (!raw) continue;

      let parsed: unknown;
      try {
        parsed = parser.parse(raw);
      } catch {
        continue;
      }

      const manifest = (parsed as Record<string, unknown>)?.manifest as Record<string, unknown> | undefined;
      const application = manifest?.application as Record<string, unknown> | undefined;
      if (!application) continue;

      findings.push(...checkAllowBackup(file, application));
      findings.push(...checkDebuggable(file, application));
      findings.push(...checkCleartextTraffic(file, application));
      findings.push(...checkExportedComponents(file, application));
      findings.push(...checkExportedProviders(file, application));
    }

    return findings;
  },
};

function asArray<T>(node: T | T[] | undefined): T[] {
  if (node === undefined) return [];
  return Array.isArray(node) ? node : [node];
}

function attr(node: Record<string, unknown> | undefined, name: string): string | undefined {
  const value = node?.[`@_android:${name}`];
  return typeof value === "string" ? value : undefined;
}

function checkAllowBackup(file: string, application: Record<string, unknown>): Finding[] {
  // Android's real default when the attribute is omitted is true — so
  // "not set" is flagged the same as "explicitly true", unlike every other
  // check in this file (which only act on an explicit value).
  const allowBackup = attr(application, "allowBackup");
  if (allowBackup === "false") return [];

  return [
    {
      id: "security.android-manifest-misconfig:allow-backup",
      checkId: "security.android-manifest-misconfig",
      domain: "security",
      title: "app data backup is not disabled",
      detail:
        allowBackup === "true"
          ? "android:allowBackup=\"true\" is set on <application>. On a debuggable build or a device with USB debugging enabled, this lets app data be extracted via `adb backup` without root."
          : "android:allowBackup is not set on <application> — it defaults to true. On a debuggable build or a device with USB debugging enabled, this lets app data be extracted via `adb backup` without root.",
      severity: 5,
      confidence: 0.75,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: 'Sets android:allowBackup="false", or scopes backup content with android:dataExtractionRules/fullBackupContent.',
        fixAvailable: false,
        guidance:
          'Add android:allowBackup="false" to <application> unless you specifically rely on Android backup. If you do, scope exactly what gets backed up with android:dataExtractionRules (Android 12+) or android:fullBackupContent instead of leaving it unrestricted — dismiss this finding if you\'ve already done that.',
      },
      locator: { file },
    },
  ];
}

function checkDebuggable(file: string, application: Record<string, unknown>): Finding[] {
  if (attr(application, "debuggable") !== "true") return [];

  return [
    {
      id: "security.android-manifest-misconfig:debuggable",
      checkId: "security.android-manifest-misconfig",
      domain: "security",
      title: "debuggable is hardcoded true in the manifest",
      detail:
        'android:debuggable="true" is hardcoded on <application> in the main manifest. This is normally set automatically per build variant (true for debug, false for release) — hardcoding it here forces every build, including release, to stay debuggable. A debuggable release build lets any app on the device attach a debugger and read process memory/data.',
      severity: 8,
      confidence: 0.9,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Removes the hardcoded android:debuggable attribute and lets the build variant control it.",
        fixAvailable: false,
        guidance: "Delete android:debuggable from AndroidManifest.xml entirely — Gradle already sets it correctly per build type (debug vs. release) unless something is overriding that here.",
      },
      locator: { file },
    },
  ];
}

function checkCleartextTraffic(file: string, application: Record<string, unknown>): Finding[] {
  if (attr(application, "usesCleartextTraffic") !== "true") return [];

  return [
    {
      id: "security.android-manifest-misconfig:cleartext-traffic",
      checkId: "security.android-manifest-misconfig",
      domain: "security",
      title: "cleartext (unencrypted HTTP) traffic is explicitly allowed",
      detail:
        'android:usesCleartextTraffic="true" is set on <application>. This allows plain HTTP (not HTTPS) network requests app-wide, which can be read or modified in transit by anyone on the same network.',
      severity: 7,
      confidence: 0.85,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: "Removes usesCleartextTraffic (or scopes it to a specific domain via a network security config) so all traffic is HTTPS-only.",
        fixAvailable: false,
        guidance:
          'Remove android:usesCleartextTraffic="true" so the platform default (HTTPS-only) applies. If one specific host genuinely needs plain HTTP (e.g. a local dev server), scope that narrowly with a network security config XML\'s <domain-config cleartextTrafficPermitted="true"> instead of allowing it app-wide.',
      },
      locator: { file },
    },
  ];
}

function isLauncherActivity(component: Record<string, unknown>): boolean {
  const filters = asArray(component["intent-filter"] as Record<string, unknown> | Record<string, unknown>[] | undefined);
  return filters.some((filter) => {
    const actions = asArray(filter.action as Record<string, unknown> | Record<string, unknown>[] | undefined);
    const categories = asArray(filter.category as Record<string, unknown> | Record<string, unknown>[] | undefined);
    const hasMain = actions.some((a) => a["@_android:name"] === "android.intent.action.MAIN");
    const hasLauncher = categories.some((c) => c["@_android:name"] === "android.intent.category.LAUNCHER");
    return hasMain && hasLauncher;
  });
}

function checkExportedComponents(file: string, application: Record<string, unknown>): Finding[] {
  const findings: Finding[] = [];

  for (const tag of EXPORTED_COMPONENT_TAGS) {
    const components = asArray(application[tag] as Record<string, unknown> | Record<string, unknown>[] | undefined);
    for (const component of components) {
      if (attr(component, "exported") !== "true") continue;
      if (attr(component, "permission")) continue;
      if (tag === "activity" && isLauncherActivity(component)) continue; // the launcher activity is SUPPOSED to be exported

      const name = attr(component, "name") ?? "(unnamed)";
      findings.push({
        id: `security.android-manifest-misconfig:exported:${tag}:${name}`,
        checkId: "security.android-manifest-misconfig",
        domain: "security",
        title: `exported ${tag} with no permission guard`,
        detail: `<${tag} android:name="${name}"> is exported (android:exported="true") with no android:permission set. Any other app on the device can invoke this component directly.`,
        severity: 6,
        confidence: 0.7,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: `Adds android:permission to ${name}, or sets android:exported="false" if it's not meant to be called from other apps.`,
          fixAvailable: false,
          guidance: `If ${name} is only ever launched from within this app, set android:exported="false". If it's genuinely meant to be invoked by other apps (e.g. a deep link target), add android:permission restricting who can call it, and validate any Intent extras it reads — never trust them as if they came from your own app.`,
        },
        locator: { file },
      });
    }
  }

  return findings;
}

function checkExportedProviders(file: string, application: Record<string, unknown>): Finding[] {
  const providers = asArray(application.provider as Record<string, unknown> | Record<string, unknown>[] | undefined);
  const findings: Finding[] = [];

  for (const provider of providers) {
    if (attr(provider, "exported") !== "true") continue;
    // Any one of these three narrows access — only flag when NONE are
    // present at all (fully open). A provider with only readPermission set
    // (write still unguarded) isn't distinguished from a fully-guarded one
    // here; that asymmetric case isn't checked.
    if (attr(provider, "permission") || attr(provider, "readPermission") || attr(provider, "writePermission")) continue;

    const name = attr(provider, "name") ?? "(unnamed)";
    findings.push({
      id: `security.android-manifest-misconfig:exported-provider:${name}`,
      checkId: "security.android-manifest-misconfig",
      domain: "security",
      title: "exported content provider with no read/write permission",
      detail: `<provider android:name="${name}"> is exported (android:exported="true") with no android:permission/readPermission/writePermission set. Any other app on the device can query or write to it directly — a common real-world data-leakage vector.`,
      severity: 8,
      confidence: 0.75,
      applicability: 1,
      remediationTier: "yellow",
      remediation: {
        summary: `Adds android:permission (or readPermission/writePermission) to ${name}, or sets android:exported="false" if it's not meant to be used by other apps.`,
        fixAvailable: false,
        guidance: `Most ContentProviders only need to be reachable from within the same app (e.g. backing a FileProvider for sharing, or a Room database) — set android:exported="false" unless another app genuinely needs to query this one. If it must stay exported, add android:permission restricting access.`,
      },
      locator: { file },
    });
  }

  return findings;
}
