import { readFile, writeFile, access, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { unifiedDiff } from "./diffUtil.js";
import { findObjectLiteralAfter } from "./braceMatch.js";

export const SENTRY_VERSION = "^8.0.0";
export const PYTHON_SENTRY_SDK_SPEC = "sentry-sdk>=2.0.0";
export const JAVA_SENTRY_VERSION = "7.14.0";
export const DOTNET_SENTRY_VERSION = "4.13.0";
export const CARGO_SENTRY_VERSION = "0.34";

export const PYTHON_SENTRY_INIT_SNIPPET = `import os
import sentry_sdk


def init_sentry() -> None:
    """Call this once at your app's entrypoint, before creating your Flask/FastAPI/Django app."""
    sentry_sdk.init(
        dsn=os.environ.get("SENTRY_DSN", ""),
        traces_sample_rate=1.0,
    )
`;

export const CLIENT_CONFIG = `import * as Sentry from "@sentry/nextjs";

// Placeholder DSN — this is a safe no-op until NEXT_PUBLIC_SENTRY_DSN is set.
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN ?? "",
  tracesSampleRate: 1.0,
});
`;

export const SERVER_CONFIG = `import * as Sentry from "@sentry/nextjs";

// Placeholder DSN — this is a safe no-op until SENTRY_DSN is set.
Sentry.init({
  dsn: process.env.SENTRY_DSN ?? "",
  tracesSampleRate: 1.0,
});
`;

export const EDGE_CONFIG = `import * as Sentry from "@sentry/nextjs";

// Placeholder DSN — this is a safe no-op until SENTRY_DSN is set.
Sentry.init({
  dsn: process.env.SENTRY_DSN ?? "",
  tracesSampleRate: 1.0,
});
`;

// Next.js's own hook (stable since 13.4, no config flag needed) — without
// this, sentry.server.config.ts/sentry.edge.config.ts are never imported by
// anything and just sit there doing nothing. Split by NEXT_RUNTIME because
// the server config can use Node-only APIs the edge runtime doesn't have.
export const INSTRUMENTATION_CONFIG = `export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}
`;

const NEXT_CONFIG_CANDIDATES = ["next.config.js", "next.config.mjs", "next.config.ts"];

// CJS `module.exports = {...}` and ESM `export default {...}` both need to
// be recognized — a real repo could use either depending on package.json
// "type". Order matters: check the more specific `export default` pattern
// isn't accidentally matched by a broader CJS regex.
const ASSIGNMENT_PATTERNS: { pattern: RegExp; isEsm: boolean }[] = [
  { pattern: /export\s+default\s+/, isEsm: true },
  { pattern: /module\.exports\s*=/, isEsm: false },
];

export async function applySentryScaffoldFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "observability.no-error-monitoring";

  const hasPackageJson = await exists(join(opts.repoRoot, "package.json"));
  const hasRequirements = await exists(join(opts.repoRoot, "requirements.txt"));
  const hasPom = await exists(join(opts.repoRoot, "pom.xml"));
  const csprojFiles = await findAllCsproj(opts.repoRoot);
  const cargoTomlFiles = await findAllCargoToml(opts.repoRoot);

  if (!hasPackageJson && !hasRequirements && !hasPom && csprojFiles.length === 0 && cargoTomlFiles.length === 0) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no supported ecosystem (npm/pip/Maven/.NET/Rust) detected in the repo" };
  }

  const files: string[] = [];
  const writes: Array<{ path: string; content: string }> = [];
  const diffs: Array<{ file: string; diff: string }> = [];
  const partialReasons: string[] = [];

  if (hasPackageJson) {
    const hasClientConfig = await exists(join(opts.repoRoot, "sentry.client.config.ts"));
    const hasServerConfig = await exists(join(opts.repoRoot, "sentry.server.config.ts"));
    const hasEdgeConfig = await exists(join(opts.repoRoot, "sentry.edge.config.ts"));
    const hasInstrumentation = (await exists(join(opts.repoRoot, "instrumentation.ts"))) || (await exists(join(opts.repoRoot, "instrumentation.js")));
    const packageJsonRaw = await readFile(join(opts.repoRoot, "package.json"), "utf-8").catch(() => undefined);

    const computedFiles = computeSentryScaffoldFiles({ hasClientConfig, hasServerConfig, hasEdgeConfig, hasInstrumentation, packageJsonRaw });
    const configWrap = await computeNextConfigWrap(opts.repoRoot);

    for (const file of computedFiles) {
      writes.push(file);
      files.push(file.path);
    }
    if (configWrap.applicable) {
      writes.push({ path: configWrap.configFile, content: configWrap.newContent });
      files.push(configWrap.configFile);
      diffs.push({ file: configWrap.configFile, diff: configWrap.diff });
    } else if (computedFiles.length > 0) {
      // withSentryConfig() is what actually gets sentry.client.config.ts
      // loaded into the client bundle — without it, error capture still
      // works server-side, but client-side capture silently never starts.
      // Only worth mentioning if there was actually something to wrap
      // (computedFiles.length > 0 means npm scaffolding ran at all).
      partialReasons.push(
        `couldn't automatically wrap next.config: ${configWrap.reason}. Client-side error capture won't work until next.config's export is wrapped in withSentryConfig() — add it manually`,
      );
    }
  }

  if (hasRequirements) {
    const requirementsRaw = await readFile(join(opts.repoRoot, "requirements.txt"), "utf-8").catch(() => undefined);
    const hasInitFile = await exists(join(opts.repoRoot, "sentry_init.py"));
    for (const file of computePythonSentryScaffold({ requirementsRaw, hasInitFile })) {
      writes.push(file);
      files.push(file.path);
    }
  }

  if (hasPom) {
    const pomRaw = await readFile(join(opts.repoRoot, "pom.xml"), "utf-8").catch(() => "");
    const mavenResult = computeMavenSentryDependencyInsert(pomRaw);
    if (mavenResult.applicable) {
      writes.push({ path: "pom.xml", content: mavenResult.newContent });
      files.push("pom.xml");
    } else if (mavenResult.reason !== "a Sentry dependency already appears in pom.xml") {
      // Only surface the "couldn't insert" case, not "already present" —
      // the latter is expected/silent, same as the npm/pip paths finding
      // nothing missing.
      partialReasons.push(`pom.xml: ${mavenResult.reason}`);
    }
  }

  if (csprojFiles.length === 1) {
    const csprojPath = csprojFiles[0];
    const csprojRaw = await readFile(join(opts.repoRoot, csprojPath), "utf-8").catch(() => "");
    const dotnetResult = computeDotnetSentryDependencyInsert(csprojRaw);
    if (dotnetResult.applicable) {
      writes.push({ path: csprojPath, content: dotnetResult.newContent });
      files.push(csprojPath);
    } else if (dotnetResult.reason !== "a Sentry package reference already appears in this .csproj") {
      partialReasons.push(`${csprojPath}: ${dotnetResult.reason}`);
    }
  } else if (csprojFiles.length > 1) {
    // Same "decline rather than guess" posture as everywhere else in this
    // file — with multiple projects (a normal .NET solution layout), which
    // one is the actual web app entry point isn't something file names
    // alone can safely determine.
    partialReasons.push(`found ${csprojFiles.length} .csproj files — can't safely guess which project is the web app; add the Sentry.AspNetCore PackageReference manually`);
  }

  if (cargoTomlFiles.length > 0) {
    // A single-crate repo (one Cargo.toml) is unambiguous. A Cargo
    // workspace usually has several member crates plus a root Cargo.toml —
    // if that root itself declares [dependencies] (i.e. it's a real crate,
    // not a pure virtual workspace manifest with only a [workspace] table),
    // it's the safe, conventional place to add a dependency any member can
    // then use, same reasoning as targeting the one .csproj when there's
    // only one. Otherwise — a pure virtual workspace root, or more than one
    // real crate and no obvious entry point — decline rather than guess
    // which member crate actually runs.
    let target: string | undefined;
    if (cargoTomlFiles.length === 1) {
      target = cargoTomlFiles[0];
    } else if (cargoTomlFiles.includes("Cargo.toml")) {
      const rootContent = await readFile(join(opts.repoRoot, "Cargo.toml"), "utf-8").catch(() => "");
      if (/^\[dependencies\]$/m.test(rootContent)) target = "Cargo.toml";
    }

    if (target) {
      const cargoTomlRaw = await readFile(join(opts.repoRoot, target), "utf-8").catch(() => "");
      const cargoResult = computeCargoSentryDependencyInsert(cargoTomlRaw);
      if (cargoResult.applicable) {
        writes.push({ path: target, content: cargoResult.newContent });
        files.push(target);
      } else if (cargoResult.reason !== "a sentry dependency already appears in this Cargo.toml") {
        partialReasons.push(`${target}: ${cargoResult.reason}`);
      }
    } else if (cargoTomlFiles.length > 1) {
      partialReasons.push(
        `found ${cargoTomlFiles.length} Cargo.toml files (a workspace) with no root [dependencies] table — can't safely guess which member crate is the entry point; add the sentry crate manually`,
      );
    }
  }

  if (files.length === 0) {
    const reason = partialReasons.length > 0 ? partialReasons.join("; ") : "Sentry config/dependency already present";
    return { checkId, files: [], applied: false, skipped: true, reason };
  }

  if (!opts.dryRun) {
    for (const w of writes) await writeFile(join(opts.repoRoot, w.path), w.content, "utf-8");
  }

  return {
    checkId,
    files,
    applied: !opts.dryRun,
    skipped: false,
    reason: partialReasons.length > 0 ? `wrote ${files.length} file(s), but ${partialReasons.join("; and ")}.` : undefined,
    diffs: diffs.length > 0 ? diffs : undefined,
  };
}

export interface SentryScaffoldFile {
  path: string;
  content: string;
}

/** Pure — no I/O. Decides which scaffold files (and package.json) still need writing. */
export function computeSentryScaffoldFiles(opts: {
  hasClientConfig: boolean;
  hasServerConfig: boolean;
  hasEdgeConfig: boolean;
  hasInstrumentation: boolean;
  packageJsonRaw?: string;
}): SentryScaffoldFile[] {
  const files: SentryScaffoldFile[] = [];

  if (!opts.hasClientConfig) files.push({ path: "sentry.client.config.ts", content: CLIENT_CONFIG });
  if (!opts.hasServerConfig) files.push({ path: "sentry.server.config.ts", content: SERVER_CONFIG });
  if (!opts.hasEdgeConfig) files.push({ path: "sentry.edge.config.ts", content: EDGE_CONFIG });
  if (!opts.hasInstrumentation) files.push({ path: "instrumentation.ts", content: INSTRUMENTATION_CONFIG });

  if (opts.packageJsonRaw) {
    const pkg = JSON.parse(opts.packageJsonRaw) as Record<string, unknown>;
    const deps = (pkg.dependencies as Record<string, string> | undefined) ?? {};
    if (!deps["@sentry/nextjs"]) {
      deps["@sentry/nextjs"] = SENTRY_VERSION;
      pkg.dependencies = deps;
      files.push({ path: "package.json", content: JSON.stringify(pkg, null, 2) + "\n" });
    }
  }

  return files;
}

/**
 * Pure — no I/O. Root-level requirements.txt only (same single-app-at-root
 * scope as the npm scaffold above, not a new limitation) — appends the SDK
 * dependency if missing and always writes a standalone init snippet the
 * human wires in themselves. Deliberately doesn't try to guess WHERE to
 * call it (Flask/FastAPI/Django/a plain script all differ) — same
 * conservative "don't guess business/app structure" posture as
 * security.missing-rls staying manual.
 */
export function computePythonSentryScaffold(opts: { requirementsRaw?: string; hasInitFile: boolean }): SentryScaffoldFile[] {
  const files: SentryScaffoldFile[] = [];

  if (opts.requirementsRaw !== undefined && !/sentry-sdk/i.test(opts.requirementsRaw)) {
    const withoutTrailingBlank = opts.requirementsRaw.replace(/\s*$/, "");
    const newContent = (withoutTrailingBlank ? withoutTrailingBlank + "\n" : "") + `${PYTHON_SENTRY_SDK_SPEC}\n`;
    files.push({ path: "requirements.txt", content: newContent });
  }

  if (!opts.hasInitFile) {
    files.push({ path: "sentry_init.py", content: PYTHON_SENTRY_INIT_SNIPPET });
  }

  return files;
}

export interface MavenSentryDependencyResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

/**
 * Pure — no I/O. Additive-only: inserts a <dependency> block right after
 * the first <dependencies> tag, same "safe, minimal, decline rather than
 * guess" contract as computeSentryConfigWrap below — a regex match, not a
 * real XML parse, so a pom with no top-level <dependencies> block (e.g. a
 * parent-only pom with just <dependencyManagement>) declines rather than
 * risk inserting somewhere wrong. Deliberately doesn't scaffold an actual
 * Sentry.init() call anywhere — unlike Next.js's fixed app-root convention
 * or a loose Python script, a Java source file's location is dictated by
 * its package declaration, which nothing here can safely guess.
 */
export function computeMavenSentryDependencyInsert(pomContent: string): MavenSentryDependencyResult {
  if (/io\.sentry/i.test(pomContent)) {
    return { applicable: false, reason: "a Sentry dependency already appears in pom.xml", newContent: pomContent };
  }

  const match = /<dependencies>/.exec(pomContent);
  if (!match) {
    return { applicable: false, reason: "no <dependencies> block found in pom.xml — add the Sentry dependency manually", newContent: pomContent };
  }

  const insertAt = match.index + match[0].length;
  const dependencyBlock = `\n    <dependency>\n      <groupId>io.sentry</groupId>\n      <artifactId>sentry</artifactId>\n      <version>${JAVA_SENTRY_VERSION}</version>\n    </dependency>`;
  const newContent = pomContent.slice(0, insertAt) + dependencyBlock + pomContent.slice(insertAt);
  return { applicable: true, newContent };
}

export interface DotnetSentryDependencyResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

/**
 * Pure — no I/O. Additive-only, same "insert after the first matching tag,
 * decline rather than guess" contract as computeMavenSentryDependencyInsert
 * right below. Deliberately does NOT also scaffold a UseSentry() call site
 * the way the npm path scaffolds sentry.server.config.ts — unlike an inert
 * Python script, a stray .cs file is auto-included and COMPILED by an
 * SDK-style .csproj's default globs, so writing one risks a real build
 * break (top-level-statement collisions, missing usings, wrong target
 * framework) rather than just sitting unused until imported. Same
 * "don't guess business/app structure" call the existing Java path already
 * made for its own, less severe version of this exact risk.
 */
export function computeDotnetSentryDependencyInsert(csprojContent: string): DotnetSentryDependencyResult {
  if (/sentry/i.test(csprojContent)) {
    return { applicable: false, reason: "a Sentry package reference already appears in this .csproj", newContent: csprojContent };
  }

  const match = /<ItemGroup>/.exec(csprojContent);
  if (!match) {
    return { applicable: false, reason: "no <ItemGroup> found in this .csproj — add the Sentry.AspNetCore PackageReference manually", newContent: csprojContent };
  }

  const insertAt = match.index + match[0].length;
  const referenceLine = `\n    <PackageReference Include="Sentry.AspNetCore" Version="${DOTNET_SENTRY_VERSION}" />`;
  const newContent = csprojContent.slice(0, insertAt) + referenceLine + csprojContent.slice(insertAt);
  return { applicable: true, newContent };
}

export interface CargoSentryDependencyResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

/**
 * Pure — no I/O. Additive-only: inserts a `sentry = "X.Y"` line right after
 * the first literal `[dependencies]` table header, same "safe, minimal,
 * decline rather than guess" contract as computeMavenSentryDependencyInsert
 * above — a regex match, not a real TOML parse, so a Cargo.toml with no
 * top-level [dependencies] table (a pure virtual workspace manifest, or a
 * crate with only dev/build dependencies) declines rather than risk
 * inserting somewhere wrong. Deliberately doesn't scaffold an actual
 * sentry::init() call anywhere — same "don't guess business/app structure"
 * posture as the Java/`.NET paths, and a stray .rs file isn't even
 * guaranteed to compile in unless declared via a `mod` statement, so there's
 * no safe default entry point to write one into either.
 */
export function computeCargoSentryDependencyInsert(cargoTomlContent: string): CargoSentryDependencyResult {
  if (/sentry/i.test(cargoTomlContent)) {
    return { applicable: false, reason: "a sentry dependency already appears in this Cargo.toml", newContent: cargoTomlContent };
  }

  const match = /^\[dependencies\]$/m.exec(cargoTomlContent);
  if (!match) {
    return { applicable: false, reason: "no [dependencies] table found in this Cargo.toml — add the sentry crate manually", newContent: cargoTomlContent };
  }

  const insertAt = match.index + match[0].length;
  const dependencyLine = `\nsentry = "${CARGO_SENTRY_VERSION}"`;
  const newContent = cargoTomlContent.slice(0, insertAt) + dependencyLine + cargoTomlContent.slice(insertAt);
  return { applicable: true, newContent };
}

interface ComputeWrapResult {
  applicable: boolean;
  reason?: string;
  newContent: string;
}

/**
 * Pure — no I/O. Shared by both write paths: applySentryScaffoldFix reads
 * from real disk, computeFixesForPR.ts (the hosted app's PR flow) reads via
 * a RepoHandle (e.g. an in-memory GitHub tarball) — same contract as
 * computeHeadersInsertion in addSecurityHeaders.ts, kept separate here only
 * because IT already existed as one function and this one is new.
 */
export function computeSentryConfigWrap(content: string): ComputeWrapResult {
  if (/withSentryConfig\s*\(/.test(content)) {
    return { applicable: false, reason: "next.config already calls withSentryConfig — nothing to change", newContent: content };
  }

  let assignment: { end: number; isEsm: boolean } | undefined;
  for (const { pattern, isEsm } of ASSIGNMENT_PATTERNS) {
    const match = pattern.exec(content);
    if (match) {
      assignment = { end: match.index + match[0].length, isEsm };
      break;
    }
  }
  if (!assignment) {
    return { applicable: false, reason: "no module.exports/export default assignment found in next.config — edit manually", newContent: content };
  }

  let i = assignment.end;
  while (i < content.length && /\s/.test(content[i])) i++;

  let wrapOpenIndex: number;
  let wrapCloseIndex: number;
  if (content[i] === "{") {
    const span = findObjectLiteralAfter(content, i);
    if (!span) {
      return { applicable: false, reason: "next.config's exported object literal has unbalanced braces — edit manually", newContent: content };
    }
    wrapOpenIndex = span.openIndex;
    wrapCloseIndex = span.closeIndex + 1;
  } else {
    const identMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(content.slice(i));
    if (!identMatch) {
      return { applicable: false, reason: "next.config's export isn't a plain object or identifier — edit manually", newContent: content };
    }
    const afterIdent = i + identMatch[0].length;
    // Don't chase nested wrapper calls (e.g. withBundleAnalyzer(nextConfig))
    // — same "can't safely edit this, skip" contract as braceMatch.ts's own
    // resolveConfigObjectLiteral.
    if (content[afterIdent] === "(") {
      return {
        applicable: false,
        reason: "next.config's export is already wrapped in another function call — add withSentryConfig manually",
        newContent: content,
      };
    }
    wrapOpenIndex = i;
    wrapCloseIndex = afterIdent;
  }

  const wrapped = content.slice(wrapOpenIndex, wrapCloseIndex);
  let newContent = content.slice(0, wrapOpenIndex) + `withSentryConfig(${wrapped})` + content.slice(wrapCloseIndex);

  // Simplest always-correct placement: ESM import order doesn't matter, and
  // prepending avoids needing to parse any existing import block. Applied
  // to newContent (post-wrap), not the original — the wrap above already
  // consumed the original's offsets, and prepending would shift them.
  newContent = assignment.isEsm
    ? `import { withSentryConfig } from "@sentry/nextjs";\n${newContent}`
    : `const { withSentryConfig } = require("@sentry/nextjs");\n${newContent}`;

  return { applicable: true, newContent };
}

interface NextConfigWrapResult {
  applicable: boolean;
  reason?: string;
  configFile: string;
  newContent: string;
  diff: string;
}

async function computeNextConfigWrap(repoRoot: string): Promise<NextConfigWrapResult> {
  const configFile = await findExistingConfigFile(repoRoot);
  if (!configFile) return { applicable: false, reason: "no next.config.js/.mjs/.ts found", configFile: "", newContent: "", diff: "" };

  const originalContent = await readFile(join(repoRoot, configFile), "utf-8");
  const computed = computeSentryConfigWrap(originalContent);
  if (!computed.applicable) {
    return { applicable: false, reason: computed.reason, configFile: "", newContent: "", diff: "" };
  }

  const diff = unifiedDiff(configFile, originalContent, computed.newContent);
  return { applicable: true, configFile, newContent: computed.newContent, diff };
}

async function findExistingConfigFile(repoRoot: string): Promise<string | undefined> {
  for (const candidate of NEXT_CONFIG_CANDIDATES) {
    try {
      await readFile(join(repoRoot, candidate), "utf-8");
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

// Bounded, cheap breadth-limited walk — same shape as addCiPipelineScaffold's
// own findFirst, but collects every match rather than stopping at the
// first, since the Sentry-scaffold decision above needs to know whether
// there's exactly one .csproj (safe to guess) or several (a normal
// multi-project solution, where guessing which one is the web app would be
// wrong more often than right).
const SKIP_DIRS = new Set(["node_modules", ".git", "bin", "obj", "dist", "build", ".next", "target", "__pycache__", ".venv", "venv"]);
const MAX_DEPTH = 6;

async function findAllCsproj(root: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string, relative: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name), entryRelative, depth + 1);
      } else if (entry.name.endsWith(".csproj")) {
        found.push(entryRelative);
      }
    }
  }
  await walk(root, "", 0);
  return found;
}

// Same bounded breadth-limited walk as findAllCsproj, matching Cargo.toml
// instead — needed for the same reason: a Cargo workspace commonly has
// several member crates' Cargo.toml files, and knowing there's more than
// one (vs. exactly one, safe to guess) is the whole ambiguity decision.
async function findAllCargoToml(root: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string, relative: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name), entryRelative, depth + 1);
      } else if (entry.name === "Cargo.toml") {
        found.push(entryRelative);
      }
    }
  }
  await walk(root, "", 0);
  return found;
}
