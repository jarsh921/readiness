import type { Check, CheckInput, Finding } from "@readiness/core";

// Any of these being a dependency is treated as "a real session store is
// probably wired up" — this check can't see the actual `store:` option
// passed to express-session(), so package presence is the closest signal
// available, same approximation missingRateLimit.ts makes for rate-limiter
// libraries.
const KNOWN_PRODUCTION_SESSION_STORES = [
  "connect-redis",
  "connect-mongo",
  "connect-mongodb-session",
  "connect-pg-simple",
  "connect-sqlite3",
  "express-mysql-session",
  "connect-memcached",
  "@quixo3/prisma-session-store",
  "connect-dynamodb",
];

function getDependencyNames(packageJson: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object") {
      for (const name of Object.keys(deps as Record<string, unknown>)) names.add(name);
    }
  }
  return names;
}

export const inMemorySessionStoreCheck: Check = {
  id: "reliability.in-memory-session-store",
  domain: "reliability",
  title: "express-session with no production session store configured",
  description: "Checks for express-session as a dependency with no known production-grade session store (Redis, Mongo, Postgres, etc.) also present — express-session defaults to an in-memory store that doesn't work once you run more than one instance.",
  requires: ["repo"],
  applicableEcosystems: ["npm"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    if (!input.ctx.passiveSignals.detectedEcosystems.includes("npm")) return [];

    const deps = getDependencyNames(input.repo.packageJson);
    if (!deps.has("express-session")) return [];
    if (KNOWN_PRODUCTION_SESSION_STORES.some((store) => deps.has(store))) return [];

    return [
      {
        id: "reliability.in-memory-session-store:package.json",
        checkId: "reliability.in-memory-session-store",
        domain: "reliability",
        title: "express-session with no production session store configured",
        detail: "express-session is a dependency, but no known production session store (connect-redis, connect-mongo, connect-pg-simple, etc.) is also installed. Without one, express-session falls back to its built-in MemoryStore — sessions live in a single process's RAM, so logins randomly drop the moment you run more than one instance or restart the process.",
        severity: 5,
        confidence: 0.5,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Wire up a persistent session store instead of the default in-memory one.",
          fixAvailable: false,
          guidance: "Add a store like connect-redis (if you already run Redis) or connect-pg-simple (if you already run Postgres) and pass it as the `store` option to session().",
        },
        locator: { file: "package.json" },
      },
    ];
  },
};
