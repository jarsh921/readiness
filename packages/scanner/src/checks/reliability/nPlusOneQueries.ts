import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";
import { stripCStyleComments } from "../../util/stripComments.js";

const SOURCE_GLOBS = ["**/*.{ts,tsx,js,jsx}", "!**/*.test.*", "!**/*.spec.*", "!dist/**", "!.next/**"];
const CALL_SITE = /\.(findUnique|findFirst|findMany|create|update|delete)\s*\(|\.query\s*\(/;
// Inverted proximity check vs. externalCallTimeouts.ts: there, a marker
// nearby SUPPRESSES a finding; here, a loop marker nearby TRIGGERS one.
const LOOP_MARKER = /\bfor\s*\(|\bwhile\s*\(|\.map\s*\(\s*async|\.forEach\s*\(\s*async/;
const LOOKBACK_LINES = 5;
const MAX_FINDINGS = 15;

const POOLING_MARKER = /pgbouncer|connection_limit=|pool_timeout=/i;

export const nPlusOneQueriesCheck: Check = {
  id: "reliability.n-plus-one-query",
  domain: "reliability",
  title: "Possible N+1 database query pattern",
  description:
    "Heuristic grep for a database/ORM call site sitting inside a loop construct (for/while/.map(async/.forEach(async)), plus a separate check for Prisma on a serverless-shaped deploy with no visible connection-pooling config. Regex-only — verify manually.",
  requires: ["repo"],
  applicableEcosystems: ["npm"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;
    return [...(await findNPlusOne(repo)), ...(await findMissingConnectionPooling(repo))];
  },
};

async function findNPlusOne(repo: RepoHandle): Promise<Finding[]> {
  const files = await repo.glob(SOURCE_GLOBS);
  const findings: Finding[] = [];

  for (const file of files) {
    if (findings.length >= MAX_FINDINGS) break;
    const raw = await repo.readFile(file);
    if (!raw) continue;
    const lines = stripCStyleComments(raw).split("\n");

    for (let i = 0; i < lines.length; i++) {
      if (findings.length >= MAX_FINDINGS) break;
      if (!CALL_SITE.test(lines[i])) continue;

      const windowStart = Math.max(0, i - LOOKBACK_LINES);
      const window = lines.slice(windowStart, i).join("\n");
      if (!LOOP_MARKER.test(window)) continue;

      findings.push({
        id: `reliability.n-plus-one-query:${file}:${i + 1}`,
        checkId: "reliability.n-plus-one-query",
        domain: "reliability",
        title: "Possible N+1 database query",
        detail: `${file}:${i + 1} calls a database/ORM method inside what looks like a loop. If this runs once per item in a collection, it can turn one page load into dozens or hundreds of individual queries.`,
        severity: 3,
        confidence: 0.4,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Batch this into a single query.",
          fixAvailable: false,
          guidance: "Replace the per-item call with one findMany({ where: { id: { in: [...] } } }) (or your ORM's equivalent batch/IN query) outside the loop.",
        },
        locator: { file, line: i + 1 },
      });
    }
  }

  return findings;
}

async function findMissingConnectionPooling(repo: RepoHandle): Promise<Finding[]> {
  if (!allDependencyNames(repo.packageJson).has("@prisma/client")) return [];

  const schemaFiles = await repo.glob(["**/schema.prisma"]);
  if (schemaFiles.length === 0) return [];

  // Comments must be stripped before marker-matching — a comment merely
  // mentioning pgbouncer/connection pooling would otherwise read as it
  // already being configured.
  let hasPoolingMarker = false;
  for (const schemaFile of schemaFiles) {
    const content = await repo.readFile(schemaFile);
    if (content && POOLING_MARKER.test(stripCStyleComments(content))) {
      hasPoolingMarker = true;
      break;
    }
  }
  if (!hasPoolingMarker) {
    const envExample = await repo.readFile(".env.example");
    if (envExample && POOLING_MARKER.test(stripCStyleComments(envExample))) hasPoolingMarker = true;
  }
  if (hasPoolingMarker) return [];

  return [
    {
      id: "reliability.n-plus-one-query:missing-connection-pooling",
      checkId: "reliability.n-plus-one-query",
      domain: "reliability",
      title: "Prisma with no visible connection-pooling configuration",
      detail:
        "This repo uses @prisma/client with a schema.prisma but no pgbouncer/connection_limit/pool_timeout marker was found in the schema's datasource url or .env.example's DATABASE_URL. On a serverless deploy (e.g. Vercel), each function invocation can open its own DB connection — without pooling, real traffic can exhaust your database's connection limit. This can't be fully verified from a repo scan alone (the real production connection string isn't visible here) — confirm your actual DATABASE_URL.",
      severity: 3,
      confidence: 0.3,
      applicability: 1,
      remediationTier: "red",
      remediation: {
        summary: "Confirm connection pooling (e.g. PgBouncer, or Prisma's Accelerate/Data Proxy) is configured for serverless deploys.",
        fixAvailable: false,
        guidance:
          "See Prisma's own docs on connection pooling for serverless/edge deployments — add ?pgbouncer=true&connection_limit=1 to your pooled connection string, or use Prisma Accelerate.",
      },
    },
  ];
}

function allDependencyNames(packageJson: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object") {
      for (const name of Object.keys(deps as Record<string, unknown>)) names.add(name);
    }
  }
  return names;
}
