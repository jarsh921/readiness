import { describe, it, expect } from "vitest";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { missingCsrfProtectionCheck } from "./missingCsrfProtection.js";

function fakeRepo(files: Record<string, string>): RepoHandle {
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
    mavenAllCoordinates: new Set(),
  };
}

function baseInput(repo: RepoHandle): CheckInput {
  return {
    ctx: {
      target: { hasRepo: true },
      intake: { usage: "unknown", monthOneScale: "unknown", sensitiveData: "unknown", uptimeMonitoringConfigured: "unknown", source: "default-conservative" },
      passiveSignals: { detectedEcosystems: ["npm"] },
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
