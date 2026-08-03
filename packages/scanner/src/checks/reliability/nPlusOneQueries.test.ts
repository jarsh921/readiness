import { describe, it, expect } from "vitest";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { nPlusOneQueriesCheck } from "./nPlusOneQueries.js";

function fakeRepo(files: Record<string, string>, packageJson: Record<string, unknown> = {}): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter((f) =>
        patterns.some((p) => {
          if (p.startsWith("**/") && p.endsWith(".prisma")) return f.endsWith("schema.prisma");
          const suffixMatch = /\{([^}]+)\}/.exec(p);
          if (suffixMatch) {
            const exts = suffixMatch[1].split(",");
            return exts.some((ext) => f.endsWith(`.${ext}`)) && !f.includes(".test.") && !f.includes(".spec.");
          }
          return f === p;
        }),
      );
    },
    packageJson,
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

describe("nPlusOneQueriesCheck — N+1 pattern", () => {
  it("flags a Prisma call inside a for loop", async () => {
    const content = `
      export async function getPosts(userIds: string[]) {
        const results = [];
        for (const id of userIds) {
          const post = await prisma.post.findUnique({ where: { authorId: id } });
          results.push(post);
        }
        return results;
      }
    `;
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "lib/getPosts.ts": content })));
    const n1 = findings.filter((f) => f.id.startsWith("reliability.n-plus-one-query:lib/getPosts.ts"));
    expect(n1).toHaveLength(1);
  });

  it("does not flag a findMany call outside any loop", async () => {
    const content = `
      export async function getPosts(userIds: string[]) {
        return prisma.post.findMany({ where: { authorId: { in: userIds } } });
      }
    `;
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "lib/getPosts.ts": content })));
    expect(findings).toEqual([]);
  });
});

describe("nPlusOneQueriesCheck — missing connection pooling", () => {
  it("flags Prisma + schema.prisma with no pooling marker", async () => {
    const findings = await nPlusOneQueriesCheck.run(
      baseInput(
        fakeRepo(
          { "prisma/schema.prisma": 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}' },
          { dependencies: { "@prisma/client": "^5.0.0" } },
        ),
      ),
    );
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-connection-pooling")).toBe(true);
  });

  it("does not flag when the schema already has a pgbouncer marker", async () => {
    const findings = await nPlusOneQueriesCheck.run(
      baseInput(
        fakeRepo(
          { "prisma/schema.prisma": 'datasource db {\n  url = "postgresql://user:pass@host/db?pgbouncer=true&connection_limit=1"\n}' },
          { dependencies: { "@prisma/client": "^5.0.0" } },
        ),
      ),
    );
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-connection-pooling")).toBe(false);
  });

  it("does not run the pooling check at all when @prisma/client isn't a dependency", async () => {
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "prisma/schema.prisma": "datasource db {}" }, {})));
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-connection-pooling")).toBe(false);
  });
});
