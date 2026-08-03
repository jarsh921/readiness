import fs from "node:fs/promises";
import path from "node:path";

export type AppStartPlan =
  | { kind: "node"; script: "start" | "preview" | "dev"; buildFirst: boolean }
  | { kind: "python-fastapi"; pythonExecutable: string; moduleApp: string; cwd: string };

const MAX_ANCESTOR_LEVELS = 6;
const VENV_DIR_NAMES = [".venv", "venv", "env"];
const SKIP_DIR_NAMES = new Set(["node_modules", "__pycache__", ".git", ...VENV_DIR_NAMES]);

/**
 * Figures out how to start the app at repoRoot, without starting anything —
 * pure filesystem reads only. v1 covers npm apps (Next.js, Vite, or any app
 * with a start/preview/dev script) and Python/FastAPI apps with an existing
 * venv. No install step for either — mirrors the existing "requires
 * node_modules already installed" stance: requires a venv already set up,
 * never runs pip install.
 */
export async function detectAppStartPlan(repoRoot: string): Promise<AppStartPlan> {
  if (await pathExists(path.join(repoRoot, "package.json"))) {
    return detectNodePlan(repoRoot);
  }

  if (await hasRequirementsFile(repoRoot)) {
    return detectPythonFastapiPlan(repoRoot);
  }

  throw new Error(`${repoRoot} has neither a package.json nor a requirements*.txt — --agent-test doesn't know how to start this app.`);
}

async function detectNodePlan(repoRoot: string): Promise<AppStartPlan> {
  const hasNodeModules = await hasNodeModulesAvailable(repoRoot);
  if (!hasNodeModules) {
    throw new Error(`${repoRoot} has no node_modules (checked it and its parent directories) — install dependencies before running --agent-test.`);
  }

  const scripts = await readNpmScripts(repoRoot);
  // start (Next.js and most frameworks) > preview (Vite's convention for
  // serving a production build) > dev (last resort — no production build).
  const script = (["start", "preview", "dev"] as const).find((name) => scripts[name]);
  if (!script) {
    throw new Error(`${repoRoot}'s package.json has none of a "start", "preview", or "dev" script — --agent-test doesn't know how to run it.`);
  }

  return { kind: "node", script, buildFirst: Boolean(scripts.build) };
}

async function detectPythonFastapiPlan(repoRoot: string): Promise<AppStartPlan> {
  const pythonExecutable = await findVenvPython(repoRoot);
  if (!pythonExecutable) {
    throw new Error(
      `${repoRoot} has a requirements*.txt but no virtual environment (looked for .venv/venv/env) — ` +
        `install dependencies into a venv before running --agent-test.`,
    );
  }

  const entrypoint = await findFastapiEntrypoint(repoRoot);
  if (!entrypoint) {
    throw new Error(
      `${repoRoot} has a requirements*.txt but no main.py containing a FastAPI(...) app was found (checked root and one level down) — ` +
        `--agent-test only supports FastAPI for Python apps right now.`,
    );
  }

  return { kind: "python-fastapi", pythonExecutable, moduleApp: `${entrypoint.module}:${entrypoint.varName}`, cwd: repoRoot };
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function safeReaddir(dirPath: string): Promise<string[]> {
  try {
    return await fs.readdir(dirPath);
  } catch {
    return [];
  }
}

/**
 * npm/yarn/pnpm workspaces commonly hoist dependencies to an ancestor
 * directory's node_modules rather than installing them locally in every
 * workspace member — Node's own module resolution already walks up looking
 * for node_modules, so this check has to as well, or every workspace-member
 * app would be wrongly rejected as "not installed".
 */
export async function hasNodeModulesAvailable(repoRoot: string): Promise<boolean> {
  let dir = repoRoot;
  for (let i = 0; i < MAX_ANCESTOR_LEVELS; i++) {
    if (await pathExists(path.join(dir, "node_modules"))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) break; // reached filesystem root
    dir = parent;
  }
  return false;
}

async function readNpmScripts(repoRoot: string): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(path.join(repoRoot, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
    return pkg.scripts ?? {};
  } catch {
    return {};
  }
}

// Same existence-check convention packages/scanner/src/repo/detectEcosystems.ts
// already uses for the pip ecosystem — bounded, root-only, no dependency parsing.
async function hasRequirementsFile(repoRoot: string): Promise<boolean> {
  const entries = await safeReaddir(repoRoot);
  return entries.some((e) => /^requirements.*\.txt$/i.test(e));
}

async function findVenvPython(repoRoot: string): Promise<string | undefined> {
  for (const venvName of VENV_DIR_NAMES) {
    const candidate =
      process.platform === "win32"
        ? path.join(repoRoot, venvName, "Scripts", "python.exe")
        : path.join(repoRoot, venvName, "bin", "python");
    if (await pathExists(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Bounded search (repo root + one level down, no recursion) for a main.py
 * containing a FastAPI(...) instantiation — mirrors the pom.xml search shape
 * in detectEcosystems.ts. Captures the assigned variable name via regex
 * rather than assuming "app", since that's a convention, not a guarantee.
 */
async function findFastapiEntrypoint(repoRoot: string): Promise<{ module: string; varName: string } | undefined> {
  for (const filePath of await findFilesNamed(repoRoot, "main.py")) {
    const content = await readFileSafe(filePath);
    if (!content) continue;

    const match = /(\w+)\s*=\s*FastAPI\(/.exec(content);
    if (!match) continue;

    const relative = path.relative(repoRoot, filePath);
    const module = relative.replace(/\.py$/, "").split(path.sep).join(".");
    return { module, varName: match[1] };
  }
  return undefined;
}

async function findFilesNamed(repoRoot: string, filename: string): Promise<string[]> {
  const found: string[] = [];

  const rootCandidate = path.join(repoRoot, filename);
  if (await pathExists(rootCandidate)) found.push(rootCandidate);

  for (const entry of await safeReaddir(repoRoot)) {
    if (SKIP_DIR_NAMES.has(entry)) continue;
    const entryPath = path.join(repoRoot, entry);
    if (!(await isDirectory(entryPath))) continue;

    const nested = path.join(entryPath, filename);
    if (await pathExists(nested)) found.push(nested);
  }

  return found;
}

async function readFileSafe(p: string): Promise<string | undefined> {
  try {
    return await fs.readFile(p, "utf8");
  } catch {
    return undefined;
  }
}
