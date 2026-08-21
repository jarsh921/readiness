import { readFile, writeFile, mkdir, readdir, access } from "node:fs/promises";
import { join, relative, dirname } from "node:path";
import type { ApplyFixesOptions, FixResult } from "./index.js";

const STATIC_CI_PATHS = [".gitlab-ci.yml", ".circleci/config.yml", "azure-pipelines.yml", "Jenkinsfile"];

export interface ComputeCiWorkflowInput {
  hasNpm: boolean;
  hasNpmLockfile: boolean;
  /** package.json's own "scripts" field — {} when hasNpm is false or the field is absent. Only scripts that exist get a step; a sparse or empty scripts object still yields a job with just install. */
  npmScripts: Record<string, string>;
  /** First requirements*.txt found (recursive — a monorepo's backend is often not at the root), e.g. "api/requirements.txt". Undefined means no pip project detected. */
  requirementsPath?: string;
  /** Whether that requirements file mentions pytest — the only test runner worth guessing at without misfiring on an unfamiliar one. */
  pipHasPytest: boolean;
  /** First pom.xml found (recursive, same reasoning as requirementsPath). Undefined means no Maven project detected. */
  pomPath?: string;
  /** First .sln found (recursive), falling back to the first .csproj if no .sln exists. Undefined means no .NET project detected. Unlike the Sentry-scaffold fix's "decline on ambiguity" posture, guessing one project/solution here is low-stakes — it only shapes an editable CI YAML suggestion, not a silent source-file mutation. */
  dotnetProjectPath?: string;
  /** First Cargo.toml found (recursive, same reasoning as dotnetProjectPath — a workspace root works fine as --manifest-path regardless of which member ends up being the "real" entry point, unlike the Sentry-scaffold fix's stricter posture). Undefined means no Rust project detected. */
  cargoTomlPath?: string;
  /**
   * Path from the git root to the scanned project, e.g. "apps/hosted" —
   * undefined when the scanned directory IS the git root. GitHub Actions
   * only ever discovers workflows under the git root's own
   * .github/workflows/, never a subdirectory's — so when this is set, each
   * job needs a `working-directory` default pointing back at the scanned
   * project, since every other path here (npm scripts, requirementsPath,
   * pomPath, etc.) was detected relative to it, not the git root. Found
   * live dogfooding this scanner against its own monorepo
   * (theslopstopper.com/apps/hosted): the workflow got written to
   * apps/hosted/.github/workflows/ci.yml, which GitHub Actions never reads
   * at all, since the real git root is the monorepo root one level up.
   */
  workingDirectory?: string;
}

export interface CiWorkflowFile {
  path: string;
  content: string;
}

/**
 * Pure — no I/O. One job per detected ecosystem in a single workflow file,
 * each independent so one failing job doesn't block the others. Returns
 * undefined when nothing recognizable was detected (nothing to scaffold).
 */
export function computeCiWorkflowFile(input: ComputeCiWorkflowInput): CiWorkflowFile | undefined {
  const jobs: string[] = [];
  if (input.hasNpm) jobs.push(buildNpmJob(input));
  if (input.requirementsPath) jobs.push(buildPipJob(input.requirementsPath, input.pipHasPytest, input.workingDirectory));
  if (input.pomPath) jobs.push(buildMavenJob(input.pomPath, input.workingDirectory));
  if (input.dotnetProjectPath) jobs.push(buildDotnetJob(input.dotnetProjectPath, input.workingDirectory));
  if (input.cargoTomlPath) jobs.push(buildCargoJob(input.cargoTomlPath, input.workingDirectory));
  if (jobs.length === 0) return undefined;

  const content = `name: CI\n\non:\n  push:\n    branches: [main, master]\n  pull_request:\n\njobs:\n${jobs.join("\n")}\n`;
  return { path: ".github/workflows/ci.yml", content };
}

// A job header, with an optional `defaults.run.working-directory` when the
// scanned project isn't at the git root — every command below (npm/pip/
// mvn/dotnet/cargo) then resolves relative to the project, matching how
// npmScripts/requirementsPath/pomPath/etc. were themselves detected.
function jobHeader(name: string, workingDirectory: string | undefined): string[] {
  const lines = [`  ${name}:`, "    runs-on: ubuntu-latest"];
  if (workingDirectory) lines.push("    defaults:", "      run:", `        working-directory: ${workingDirectory}`);
  lines.push("    steps:");
  return lines;
}

function buildNpmJob(input: ComputeCiWorkflowInput): string {
  const installCmd = input.hasNpmLockfile ? "npm ci" : "npm install";
  const steps = ["      - uses: actions/checkout@v4", "      - uses: actions/setup-node@v4", "        with:", "          node-version: 20", `      - run: ${installCmd}`];
  if (input.npmScripts.lint) steps.push("      - run: npm run lint");
  if (input.npmScripts.typecheck) steps.push("      - run: npm run typecheck");
  if (input.npmScripts.test) steps.push("      - run: npm test");
  if (input.npmScripts.build) steps.push("      - run: npm run build");
  return [...jobHeader("npm", input.workingDirectory), ...steps].join("\n");
}

function buildPipJob(requirementsPath: string, hasPytest: boolean, workingDirectory: string | undefined): string {
  const steps = [
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-python@v5",
    "        with:",
    '          python-version: "3.12"',
    `      - run: pip install -r ${requirementsPath}`,
  ];
  if (hasPytest) steps.push("      - run: pytest");
  return [...jobHeader("python", workingDirectory), ...steps].join("\n");
}

function buildMavenJob(pomPath: string, workingDirectory: string | undefined): string {
  const steps = [
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-java@v4",
    "        with:",
    "          distribution: temurin",
    "          java-version: 21",
    `      - run: mvn -B -f ${pomPath} test`,
  ];
  return [...jobHeader("maven", workingDirectory), ...steps].join("\n");
}

function buildDotnetJob(projectPath: string, workingDirectory: string | undefined): string {
  const steps = [
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-dotnet@v4",
    "        with:",
    '          dotnet-version: "8.0.x"',
    `      - run: dotnet restore ${projectPath}`,
    `      - run: dotnet build ${projectPath} --no-restore`,
    `      - run: dotnet test ${projectPath} --no-build`,
  ];
  return [...jobHeader("dotnet", workingDirectory), ...steps].join("\n");
}

export function buildCargoJob(cargoTomlPath: string, workingDirectory: string | undefined): string {
  const steps = [
    "      - uses: actions/checkout@v4",
    "      - uses: dtolnay/rust-toolchain@stable",
    `      - run: cargo build --locked --manifest-path ${cargoTomlPath}`,
    `      - run: cargo test --locked --manifest-path ${cargoTomlPath}`,
  ];
  return [...jobHeader("cargo", workingDirectory), ...steps].join("\n");
}

export async function applyCiPipelineFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "reliability.missing-ci-pipeline";

  // GitHub Actions only ever discovers workflows under the git ROOT's own
  // .github/workflows/ — a monorepo scan (--repo pointed at a subdirectory
  // like apps/hosted) needs the workflow written there instead, with a
  // working-directory default pointing back at the scanned project. Falls
  // back to repoRoot itself when no .git is found at all (a plain folder,
  // or a zip-extracted temp dir with no git history).
  const gitRoot = (await findGitRoot(opts.repoRoot)) ?? opts.repoRoot;
  const workingDirectory = gitRoot === opts.repoRoot ? undefined : relative(gitRoot, opts.repoRoot).split("\\").join("/");

  if (await hasCiConfig(gitRoot)) {
    // Matches ciPipeline.ts's own "found but no tests" finding — that one
    // has no automated fix (editing an unknown, arbitrary existing CI file
    // safely isn't something a template can do), so this fix only ever
    // targets the "no CI at all" case.
    return { checkId, files: [], applied: false, skipped: true, reason: "a CI config already exists — see its own finding for whether it runs tests" };
  }

  const hasNpm = await exists(join(opts.repoRoot, "package.json"));
  const npmScripts = hasNpm ? await readNpmScripts(join(opts.repoRoot, "package.json")) : {};
  const hasNpmLockfile = await exists(join(opts.repoRoot, "package-lock.json"));

  const requirementsPath = await findFirst(opts.repoRoot, (name) => /^requirements.*\.txt$/.test(name));
  const pipHasPytest = requirementsPath ? /pytest/i.test(await readFile(join(opts.repoRoot, requirementsPath), "utf-8").catch(() => "")) : false;
  const pomPath = await findFirst(opts.repoRoot, (name) => name === "pom.xml");
  const dotnetProjectPath = (await findFirst(opts.repoRoot, (name) => name.endsWith(".sln"))) ?? (await findFirst(opts.repoRoot, (name) => name.endsWith(".csproj")));
  const cargoTomlPath = await findFirst(opts.repoRoot, (name) => name === "Cargo.toml");

  const workflow = computeCiWorkflowFile({ hasNpm, hasNpmLockfile, npmScripts, requirementsPath, pipHasPytest, pomPath, dotnetProjectPath, cargoTomlPath, workingDirectory });
  if (!workflow) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no supported ecosystem (npm/pip/Maven/.NET/Rust) detected" };
  }

  if (!opts.dryRun) {
    await mkdir(join(gitRoot, ".github", "workflows"), { recursive: true });
    await writeFile(join(gitRoot, workflow.path), workflow.content, "utf-8");
  }

  // workflow.path (".github/workflows/ci.yml") is already relative to
  // wherever it was actually written (gitRoot) — reporting it unqualified
  // is correct even when that's not the same directory as opts.repoRoot.
  return { checkId, files: [workflow.path], applied: !opts.dryRun, skipped: false };
}

// Walks up from `start` looking for a `.git` entry (a directory in a normal
// checkout, a file in a worktree — access() works for either). Returns
// undefined if none is found before hitting the filesystem root.
async function findGitRoot(start: string): Promise<string | undefined> {
  let dir = start;
  for (;;) {
    if (await exists(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

async function hasCiConfig(repoRoot: string): Promise<boolean> {
  for (const path of STATIC_CI_PATHS) {
    if (await exists(join(repoRoot, path))) return true;
  }
  try {
    const entries = await readdir(join(repoRoot, ".github", "workflows"));
    return entries.some((name) => name.endsWith(".yml") || name.endsWith(".yaml"));
  } catch {
    return false;
  }
}

async function readNpmScripts(packageJsonPath: string): Promise<Record<string, string>> {
  try {
    const raw = await readFile(packageJsonPath, "utf-8");
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const scripts = pkg.scripts;
    return scripts && typeof scripts === "object" ? (scripts as Record<string, string>) : {};
  } catch {
    return {};
  }
}

// Bounded, cheap breadth-limited walk — mirrors detectEcosystems.ts's own
// recursive-for-pip/maven scope, but real-disk (readdir) instead of a
// RepoReader glob. Skips node_modules/.git/build output so a large repo
// doesn't turn this into a full tree walk.
const SKIP_DIRS = new Set(["node_modules", ".git", "bin", "obj", "dist", "build", ".next", "target", "__pycache__", ".venv", "venv"]);
const MAX_DEPTH = 6;

async function findFirst(root: string, matches: (basename: string) => boolean): Promise<string | undefined> {
  async function walk(dir: string, relative: string, depth: number): Promise<string | undefined> {
    if (depth > MAX_DEPTH) return undefined;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        const found = await walk(join(dir, entry.name), relative ? `${relative}/${entry.name}` : entry.name, depth + 1);
        if (found) return found;
      } else if (matches(entry.name)) {
        return relative ? `${relative}/${entry.name}` : entry.name;
      }
    }
    return undefined;
  }
  return walk(root, "", 0);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
