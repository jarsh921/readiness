import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { detectAppStartPlan, hasNodeModulesAvailable } from "./detectAppKind.js";

async function tempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeJson(dir: string, name: string, content: unknown): Promise<void> {
  await fs.writeFile(path.join(dir, name), JSON.stringify(content));
}

const VENV_REL_PATH =
  process.platform === "win32" ? [".venv", "Scripts", "python.exe"] : [".venv", "bin", "python"];

describe("detectAppStartPlan — node apps", () => {
  it("prefers start over preview and dev, and builds first when a build script exists", async () => {
    const dir = await tempDir("detect-node-start-");
    try {
      await fs.mkdir(path.join(dir, "node_modules"));
      await writeJson(dir, "package.json", { scripts: { start: "next start", build: "next build", dev: "next dev" } });

      const plan = await detectAppStartPlan(dir);

      expect(plan).toEqual({ kind: "node", script: "start", buildFirst: true });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("falls back to preview (Vite's production-serve convention) when there is no start script", async () => {
    const dir = await tempDir("detect-node-preview-");
    try {
      await fs.mkdir(path.join(dir, "node_modules"));
      await writeJson(dir, "package.json", { scripts: { build: "vite build", preview: "vite preview", dev: "vite" } });

      const plan = await detectAppStartPlan(dir);

      expect(plan).toEqual({ kind: "node", script: "preview", buildFirst: true });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("falls back to dev with no build step when neither start nor preview exists", async () => {
    const dir = await tempDir("detect-node-dev-");
    try {
      await fs.mkdir(path.join(dir, "node_modules"));
      await writeJson(dir, "package.json", { scripts: { dev: "some-dev-server" } });

      const plan = await detectAppStartPlan(dir);

      expect(plan).toEqual({ kind: "node", script: "dev", buildFirst: false });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when node_modules is missing", async () => {
    const dir = await tempDir("detect-node-no-modules-");
    try {
      await writeJson(dir, "package.json", { scripts: { start: "next start" } });

      await expect(detectAppStartPlan(dir)).rejects.toThrow(/node_modules/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when package.json has none of start/preview/dev", async () => {
    const dir = await tempDir("detect-node-no-scripts-");
    try {
      await fs.mkdir(path.join(dir, "node_modules"));
      await writeJson(dir, "package.json", { scripts: { lint: "eslint ." } });

      await expect(detectAppStartPlan(dir)).rejects.toThrow(/doesn't know how to run it/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("hasNodeModulesAvailable finds node_modules hoisted to an ancestor directory", async () => {
    const root = await tempDir("detect-node-hoisted-");
    try {
      await fs.mkdir(path.join(root, "node_modules"));
      const member = path.join(root, "packages", "member-app");
      await fs.mkdir(member, { recursive: true });

      expect(await hasNodeModulesAvailable(member)).toBe(true);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("detectAppStartPlan — Python/FastAPI apps", () => {
  async function writeVenvPython(dir: string): Promise<void> {
    const venvPythonPath = path.join(dir, ...VENV_REL_PATH);
    await fs.mkdir(path.dirname(venvPythonPath), { recursive: true });
    await fs.writeFile(venvPythonPath, "");
  }

  it("finds a FastAPI app at root main.py and derives the module:app target", async () => {
    const dir = await tempDir("detect-fastapi-root-");
    try {
      await fs.writeFile(path.join(dir, "requirements.txt"), "fastapi>=0.115.0\nuvicorn[standard]>=0.32.0\n");
      await fs.writeFile(path.join(dir, "main.py"), 'app = FastAPI(title="test")\n');
      await writeVenvPython(dir);

      const plan = await detectAppStartPlan(dir);

      expect(plan.kind).toBe("python-fastapi");
      if (plan.kind === "python-fastapi") {
        expect(plan.moduleApp).toBe("main:app");
        expect(plan.cwd).toBe(dir);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("finds a FastAPI app nested one level down (e.g. app/main.py) and captures a non-default variable name", async () => {
    const dir = await tempDir("detect-fastapi-nested-");
    try {
      await fs.writeFile(path.join(dir, "requirements.txt"), "fastapi\n");
      await fs.mkdir(path.join(dir, "app"));
      await fs.writeFile(path.join(dir, "app", "main.py"), 'api = FastAPI(title="route-reveal API")\n');
      await writeVenvPython(dir);

      const plan = await detectAppStartPlan(dir);

      expect(plan.kind).toBe("python-fastapi");
      if (plan.kind === "python-fastapi") {
        expect(plan.moduleApp).toBe("app.main:api");
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when no venv is found", async () => {
    const dir = await tempDir("detect-fastapi-no-venv-");
    try {
      await fs.writeFile(path.join(dir, "requirements.txt"), "fastapi\n");
      await fs.writeFile(path.join(dir, "main.py"), "app = FastAPI()\n");

      await expect(detectAppStartPlan(dir)).rejects.toThrow(/virtual environment/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when a venv exists but no FastAPI entrypoint is found", async () => {
    const dir = await tempDir("detect-fastapi-no-entrypoint-");
    try {
      await fs.writeFile(path.join(dir, "requirements.txt"), "flask\n");
      await writeVenvPython(dir);

      await expect(detectAppStartPlan(dir)).rejects.toThrow(/no main\.py containing a FastAPI/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("detectAppStartPlan — neither ecosystem", () => {
  it("throws a clear error when there is no package.json and no requirements file", async () => {
    const dir = await tempDir("detect-neither-");
    try {
      await expect(detectAppStartPlan(dir)).rejects.toThrow(/neither a package\.json nor a requirements/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
