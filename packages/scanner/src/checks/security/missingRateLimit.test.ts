import { describe, it, expect } from "vitest";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { missingRateLimitCheck } from "./missingRateLimit.js";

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

const POST_HANDLER = `
export async function POST(req: Request) {
  const body = await req.json();
  return Response.json({ ok: true });
}
`;

describe("missingRateLimitCheck", () => {
  it("flags an App Router mutating route with no rate-limit marker", async () => {
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "app/api/contact/route.ts": POST_HANDLER })));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("app/api/contact/route.ts");
  });

  it("does not flag a route that already imports a known rate-limit library", async () => {
    const content = `import { Ratelimit } from "@upstash/ratelimit";\n${POST_HANDLER}`;
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "app/api/contact/route.ts": content })));
    expect(findings).toEqual([]);
  });

  it("does not flag an App Router file with only a GET export", async () => {
    const getOnly = `export async function GET() { return Response.json({}); }`;
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "app/api/public-data/route.ts": getOnly })));
    expect(findings).toEqual([]);
  });

  it("flags any Pages Router API file with no rate-limit marker", async () => {
    const findings = await missingRateLimitCheck.run(
      baseInput(fakeRepo({ "pages/api/submit.ts": "export default function handler(req, res) { res.json({ok:true}); }" })),
    );
    expect(findings).toHaveLength(1);
  });
});
