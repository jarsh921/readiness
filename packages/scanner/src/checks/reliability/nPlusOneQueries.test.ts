import { describe, it, expect } from "vitest";
import { isMatch } from "micromatch";
import type { CheckInput, RepoHandle } from "@readiness/core";
import { nPlusOneQueriesCheck } from "./nPlusOneQueries.js";

function fakeRepo(
  files: Record<string, string>,
  packageJson: Record<string, unknown> = {},
  pythonRequirements: Map<string, string> = new Map(),
): RepoHandle {
  return {
    rootDir: "/repo",
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter(
        (f) => isMatch(f, patterns) && !f.includes(".test.") && !f.includes(".spec.") && !f.includes("_test.") && !f.includes("test_"),
      );
    },
    packageJson,
    resolvedDependencyVersions: new Map(),
    pythonRequirements,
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

  it("still detects @prisma/client and a missing pooling marker when both live in a nested monorepo package.json/schema.prisma", async () => {
    const findings = await nPlusOneQueriesCheck.run(
      baseInput(
        fakeRepo(
          {
            "package.json": JSON.stringify({ name: "my-monorepo" }),
            "apps/web/package.json": JSON.stringify({ dependencies: { "@prisma/client": "^5.0.0" } }),
            "apps/web/prisma/schema.prisma": 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}',
          },
          { name: "my-monorepo" }, // root packageJson has no @prisma/client of its own
        ),
      ),
    );
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-connection-pooling")).toBe(true);
  });

  it("does not flag when the pooling marker lives in a nested .env.example", async () => {
    const findings = await nPlusOneQueriesCheck.run(
      baseInput(
        fakeRepo(
          {
            "apps/web/prisma/schema.prisma": 'datasource db {\n  url = env("DATABASE_URL")\n}',
            "apps/web/.env.example": 'DATABASE_URL="postgresql://user:pass@host/db?pgbouncer=true&connection_limit=1"',
          },
          { dependencies: { "@prisma/client": "^5.0.0" } },
        ),
      ),
    );
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-connection-pooling")).toBe(false);
  });
});

describe("nPlusOneQueriesCheck — Python N+1 pattern", () => {
  it("flags a SQLAlchemy query call inside a for loop", async () => {
    const content = "def get_posts(user_ids):\n    results = []\n    for uid in user_ids:\n        post = session.query(Post).filter(Post.author_id == uid).first()\n        results.append(post)\n    return results\n";
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "service.py": content }), ["pip"]));
    const n1 = findings.filter((f) => f.id.startsWith("reliability.n-plus-one-query:service.py"));
    expect(n1).toHaveLength(1);
  });

  it("flags Django ORM .objects.filter(...) inside a loop", async () => {
    const content = "def get_posts(user_ids):\n    for uid in user_ids:\n        post = Post.objects.filter(author_id=uid).first()\n";
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "views.py": content }), ["pip"]));
    expect(findings.some((f) => f.id.startsWith("reliability.n-plus-one-query:views.py"))).toBe(true);
  });

  it("does not flag a .filter(...) call outside any loop", async () => {
    const content = "def get_posts(user_ids):\n    return session.query(Post).filter(Post.author_id.in_(user_ids)).all()\n";
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "service.py": content }), ["pip"]));
    expect(findings).toEqual([]);
  });
});

describe("nPlusOneQueriesCheck — Java N+1 pattern", () => {
  it("flags a repository.findById(...) call inside a for loop", async () => {
    const content =
      "public class UserService {\n  public List<User> getUsers(List<Long> ids) {\n    List<User> results = new ArrayList<>();\n    for (Long id : ids) {\n      results.add(userRepository.findById(id).orElseThrow());\n    }\n    return results;\n  }\n}\n";
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "UserService.java": content }), ["maven"]));
    const n1 = findings.filter((f) => f.id.startsWith("reliability.n-plus-one-query:UserService.java"));
    expect(n1).toHaveLength(1);
  });

  it("does not flag a findAll() call outside any loop", async () => {
    const content = "public class UserService {\n  public List<User> getUsers() {\n    return userRepository.findAll();\n  }\n}\n";
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "UserService.java": content }), ["maven"]));
    expect(findings).toEqual([]);
  });
});

describe("nPlusOneQueriesCheck — SQLAlchemy connection pooling", () => {
  const SQLALCHEMY = new Map([["sqlalchemy", "2.0.35"]]);

  it("flags create_engine() with no pooling marker when sqlalchemy is a dependency", async () => {
    const content = 'engine = create_engine("postgresql://user:pass@host/db")\n';
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "db.py": content }, {}, SQLALCHEMY), ["pip"]));
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-sqlalchemy-pooling")).toBe(true);
  });

  it("does not flag when a pooling marker is present", async () => {
    const content = 'engine = create_engine("postgresql://user:pass@host/db", pool_pre_ping=True, pool_size=5)\n';
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "db.py": content }, {}, SQLALCHEMY), ["pip"]));
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-sqlalchemy-pooling")).toBe(false);
  });

  it("does not run the pooling check at all when sqlalchemy isn't a dependency", async () => {
    const content = 'engine = create_engine("postgresql://user:pass@host/db")\n';
    const findings = await nPlusOneQueriesCheck.run(baseInput(fakeRepo({ "db.py": content }, {}, new Map()), ["pip"]));
    expect(findings.some((f) => f.id === "reliability.n-plus-one-query:missing-sqlalchemy-pooling")).toBe(false);
  });
});
