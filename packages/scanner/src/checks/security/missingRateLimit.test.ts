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
    nugetDependencies: new Map(),
    nugetAllCoordinates: new Set(),
    cargoDependencies: new Map(),
    cargoHasLockfile: false,
    cargoAllCoordinates: new Set(),
    gradleDependencies: new Map(),
    gradleHasLockfile: false,
    gradleAllCoordinates: new Set(),
    iosDependencies: new Map(),
    iosHasLockfile: false,
    iosAllCoordinates: new Set(),
  };
}

function baseInput(repo: RepoHandle, ecosystems: Array<"npm" | "pip" | "maven"> = ["npm"]): CheckInput {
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

  it("does not flag a Stripe webhook route that verifies the signature via constructEvent — regression: found live dogfooding this scanner against its own repo, where api/billing/webhook was flagged despite already rejecting any request without a valid Stripe signature before doing anything else", async () => {
    const content = `export async function POST(request) {\n  const event = stripe().webhooks.constructEvent(rawBody, signature, webhookSecret);\n  return Response.json({ ok: true });\n}`;
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "app/api/billing/webhook/route.ts": content })));
    expect(findings).toEqual([]);
  });

  it("does not flag a GitHub webhook route that verifies the signature via a custom helper — regression: found live, api/github/marketplace-webhook was flagged despite verifyGithubWebhookSignature already rejecting unsigned requests", async () => {
    const content = `export async function POST(request) {\n  if (!verifyGithubWebhookSignature(rawBody, signature, secret)) {\n    return new Response("invalid", { status: 401 });\n  }\n  return Response.json({ ok: true });\n}`;
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "app/api/github/marketplace-webhook/route.ts": content })));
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

describe("missingRateLimitCheck — Python", () => {
  it("flags a FastAPI POST route with no rate-limit marker", async () => {
    const content = '@app.post("/submit")\ndef submit(payload: dict):\n    return {"ok": True}\n';
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "main.py": content }), ["pip"]));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("main.py");
  });

  it("flags a Flask route declared via methods=[\"POST\"]", async () => {
    const content = '@app.route("/submit", methods=["POST"])\ndef submit():\n    return jsonify(ok=True)\n';
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "app.py": content }), ["pip"]));
    expect(findings).toHaveLength(1);
  });

  it("does not flag a Python route that already imports slowapi", async () => {
    const content = 'from slowapi import Limiter\n@app.post("/submit")\ndef submit():\n    return {"ok": True}\n';
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "main.py": content }), ["pip"]));
    expect(findings).toEqual([]);
  });

  it("flags an aiohttp RouteTableDef POST route with no rate-limit marker — regression for a real gap found live against scyto/ha-bluetooth-audio-manager", async () => {
    const content = 'routes = web.RouteTableDef()\n\n@routes.post("/api/restart")\nasync def restart(request):\n    return web.json_response({"ok": True})\n';
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "api.py": content }), ["pip"]));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("api.py");
  });

  it("does not flag a GET-only FastAPI route", async () => {
    const content = '@app.get("/status")\ndef status():\n    return {"ok": True}\n';
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "main.py": content }), ["pip"]));
    expect(findings).toEqual([]);
  });
});

describe("missingRateLimitCheck — Java/Spring", () => {
  it("flags a @PostMapping method with no rate-limit marker", async () => {
    const content = "@RestController\npublic class SomeController {\n  @PostMapping(\"/submit\")\n  public String submit() { return \"ok\"; }\n}\n";
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "SomeController.java": content }), ["maven"]));
    expect(findings).toHaveLength(1);
    expect(findings[0].locator?.file).toBe("SomeController.java");
  });

  it("does not flag a controller with only @GetMapping", async () => {
    const content = "@RestController\npublic class SomeController {\n  @GetMapping(\"/hello\")\n  public String hello() { return \"hello\"; }\n}\n";
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "SomeController.java": content }), ["maven"]));
    expect(findings).toEqual([]);
  });

  it("does not flag when a rate-limit library is already referenced", async () => {
    const content = "import io.github.bucket4j.Bucket4j;\n@PostMapping(\"/submit\")\npublic String submit() { return \"ok\"; }\n";
    const findings = await missingRateLimitCheck.run(baseInput(fakeRepo({ "SomeController.java": content }), ["maven"]));
    expect(findings).toEqual([]);
  });
});
