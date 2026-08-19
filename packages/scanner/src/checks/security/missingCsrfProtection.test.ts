import { describe, it, expect } from "vitest";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { missingCsrfProtectionCheck } from "./missingCsrfProtection.js";

function fakeRepo(files: Record<string, string>, mavenAllCoordinates: Set<string> = new Set(), gradleAllCoordinates: Set<string> = new Set()): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter((f) =>
        patterns.some((p) => {
          const prefix = p.split("**")[0];
          const suffix = p.slice(p.lastIndexOf("."));
          return f.startsWith(prefix) && f.endsWith(suffix);
        }),
      );
    },
    packageJson: {},
    resolvedDependencyVersions: new Map(),
    pythonRequirements: new Map(),
    mavenDependencies: new Map(),
    mavenAllCoordinates,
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

function baseInput(repo: RepoHandle, ecosystems: Array<"npm" | "pip" | "maven" | "gradle"> = ["npm"]): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ecosystems },
      flags: { fix: false, dryRun: false, yes: true, format: "table", sort: "risk" },
    },
    repo,
  };
}

describe("missingCsrfProtectionCheck", () => {
  it("flags a session-cookie-authenticated mutating route with no CSRF marker", async () => {
    const content = `
      import { cookies } from "next/headers";
      export async function POST(req: Request) {
        const session = cookies().get("session");
        return Response.json({ ok: true });
      }
    `;
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "app/api/contact/route.ts": content })));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("app/api/contact/route.ts");
  });

  it("does not flag a bearer-token-only JSON API (no session cookie read)", async () => {
    const content = `
      export async function POST(req: Request) {
        const auth = req.headers.get("authorization");
        return Response.json({ ok: true });
      }
    `;
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "app/api/webhook/route.ts": content })));
    expect(findings).toEqual([]);
  });

  it("does not flag when the file itself sets a SameSite cookie attribute", async () => {
    const content = `
      import { cookies } from "next/headers";
      export async function POST(req: Request) {
        const session = cookies().get("session");
        const responseCookieOptions = { sameSite: "strict" };
        return Response.json({ ok: true });
      }
    `;
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "app/api/contact/route.ts": content })));
    expect(findings).toEqual([]);
  });

  it("does not flag when a root middleware.ts already has a CSRF marker", async () => {
    const content = `
      import { cookies } from "next/headers";
      export async function POST(req: Request) {
        const session = cookies().get("session");
        return Response.json({ ok: true });
      }
    `;
    const findings = await missingCsrfProtectionCheck.run(
      baseInput(fakeRepo({ "app/api/contact/route.ts": content, "middleware.ts": "import { csrfMiddleware } from 'edge-csrf';" })),
    );
    expect(findings).toEqual([]);
  });
});

describe("missingCsrfProtectionCheck — Python (absence-based, same shape as npm)", () => {
  it("flags a session-authenticated FastAPI route with no CSRF marker", async () => {
    const content = '@app.post("/submit")\ndef submit(request: Request):\n    user_id = request.session["user_id"]\n    return {"ok": True}\n';
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "main.py": content }), ["pip"]));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("main.py");
  });

  it("does not flag a Python route with no session-based auth", async () => {
    const content = '@app.post("/submit")\ndef submit(token: str = Header(...)):\n    return {"ok": True}\n';
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "main.py": content }), ["pip"]));
    expect(findings).toEqual([]);
  });

  it("flags a session-authenticated aiohttp RouteTableDef route with no CSRF marker — regression for a real gap found live against scyto/ha-bluetooth-audio-manager", async () => {
    const content =
      'routes = web.RouteTableDef()\n\n@routes.post("/api/set-adapter")\nasync def set_adapter(request):\n    user_id = request.session["user_id"]\n    return web.json_response({"ok": True})\n';
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "api.py": content }), ["pip"]));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("api.py");
  });
});

describe("missingCsrfProtectionCheck — Java/Spring (explicit-disable, inverted shape)", () => {
  const SPRING_SECURITY = new Set(["org.springframework.boot:spring-boot-starter-security"]);

  it("flags .csrf().disable() when spring-security is a real dependency", async () => {
    const content = "@Configuration\npublic class SecurityConfig {\n  http.csrf().disable();\n}\n";
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "SecurityConfig.java": content }, SPRING_SECURITY), ["maven"]));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("SecurityConfig.java");
  });

  it("flags the lambda-DSL form (.csrf(csrf -> csrf.disable()))", async () => {
    const content = "http.csrf(csrf -> csrf.disable());\n";
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "SecurityConfig.java": content }, SPRING_SECURITY), ["maven"]));
    expect(findings).toHaveLength(1);
  });

  it("does not fire when spring-security isn't a dependency at all, even with a .csrf() call present", async () => {
    const content = "http.csrf().disable();\n";
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "SecurityConfig.java": content }, new Set()), ["maven"]));
    expect(findings).toEqual([]);
  });

  it("does not flag when csrf is configured but not disabled", async () => {
    const content = "http.csrf(csrf -> csrf.csrfTokenRepository(CookieCsrfTokenRepository.withHttpOnlyFalse()));\n";
    const findings = await missingCsrfProtectionCheck.run(baseInput(fakeRepo({ "SecurityConfig.java": content }, SPRING_SECURITY), ["maven"]));
    expect(findings).toEqual([]);
  });

  it("detects spring-security via gradleAllCoordinates and scans a Kotlin SecurityConfig.kt", async () => {
    const content = "http.csrf().disable()\n";
    const findings = await missingCsrfProtectionCheck.run(
      baseInput(fakeRepo({ "SecurityConfig.kt": content }, new Set(), SPRING_SECURITY), ["gradle"]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("SecurityConfig.kt");
  });
});
