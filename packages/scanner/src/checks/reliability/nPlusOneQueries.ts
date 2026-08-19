import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";
import { stripCStyleComments, stripPythonComments } from "../../util/stripComments.js";
import { allDependencyNames } from "../../repo/allDependencyNames.js";

const NPM_GLOBS = ["**/*.{ts,tsx,js,jsx}", "!**/*.test.*", "!**/*.spec.*", "!dist/**", "!.next/**"];
const NPM_CALL_SITE = /\.(findUnique|findFirst|findMany|create|update|delete)\s*\(|\.query\s*\(/;
// Inverted proximity check vs. externalCallTimeouts.ts: there, a marker
// nearby SUPPRESSES a finding; here, a loop marker nearby TRIGGERS one.
const NPM_LOOP_MARKER = /\bfor\s*\(|\bwhile\s*\(|\.map\s*\(\s*async|\.forEach\s*\(\s*async/;

// SQLAlchemy (session.query(...), Model.query.filter(...)) and Django ORM
// (Model.objects.filter(...)/.get(...)) call shapes in one pattern.
const PY_GLOBS = ["**/*.py", "!**/test_*.py", "!**/*_test.py"];
const PY_CALL_SITE = /\.query\s*\(|\.filter(_by)?\s*\(|\.objects\.(filter|get|all|filter_by)\s*\(/i;
const PY_LOOP_MARKER = /\bfor\s+\w+\s+in\s+|\bwhile\s*:/;

// Spring Data JPA derived-query convention (findById/findByX/findAll/findOne)
// plus EntityManager.find(...).
const JAVA_GLOBS = ["**/*.java", "**/*.kt", "!**/target/**", "!**/build/**"];
const JAVA_CALL_SITE = /\.find(ById|By\w+|All|One)?\s*\(|entityManager\.find\s*\(/;
const JAVA_LOOP_MARKER = /\bfor\s*\(|\bwhile\s*\(|\.forEach\s*\(|\.stream\s*\(\)\.\w+\(/;

const LOOKBACK_LINES = 5;
const MAX_FINDINGS = 15;

const POOLING_MARKER = /pgbouncer|connection_limit=|pool_timeout=/i;
const SQLALCHEMY_POOLING_MARKER = /pool_size|pool_pre_ping|NullPool|poolclass|pgbouncer|QueuePool/i;

export const nPlusOneQueriesCheck: Check = {
  id: "reliability.n-plus-one-query",
  domain: "reliability",
  title: "possible N+1 database query pattern",
  description:
    "Heuristic grep for a database/ORM call site sitting inside a loop construct, plus a connection-pooling check for Prisma (npm) and SQLAlchemy (pip) on serverless-shaped deploys. Regex-only — verify manually. No Java pooling equivalent: Spring Boot auto-configures HikariCP with sane pooling defaults out of the box, unlike Prisma/SQLAlchemy, so 'missing pooling' isn't a common real failure mode there.",
  requires: ["repo"],
  applicableEcosystems: ["npm", "pip", "maven", "gradle"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;
    const ecosystems = input.ctx.passiveSignals.detectedEcosystems;

    const findings: Finding[] = [];

    if (ecosystems.includes("npm")) {
      findings.push(...(await findNPlusOne(repo, NPM_GLOBS, stripCStyleComments, NPM_CALL_SITE, NPM_LOOP_MARKER, findings.length)));
      findings.push(...(await findMissingConnectionPooling(repo)));
    }
    if (ecosystems.includes("pip")) {
      findings.push(...(await findNPlusOne(repo, PY_GLOBS, stripPythonComments, PY_CALL_SITE, PY_LOOP_MARKER, findings.length)));
      findings.push(...(await findMissingSqlAlchemyPooling(repo)));
    }
    if (ecosystems.includes("maven") || ecosystems.includes("gradle")) {
      findings.push(...(await findNPlusOne(repo, JAVA_GLOBS, stripCStyleComments, JAVA_CALL_SITE, JAVA_LOOP_MARKER, findings.length)));
    }

    return findings;
  },
};

async function findNPlusOne(
  repo: RepoHandle,
  globs: string[],
  stripComments: (source: string) => string,
  callSite: RegExp,
  loopMarker: RegExp,
  alreadyFound: number,
): Promise<Finding[]> {
  const files = await repo.glob(globs);
  const findings: Finding[] = [];

  for (const file of files) {
    if (alreadyFound + findings.length >= MAX_FINDINGS) break;
    const raw = await repo.readFile(file);
    if (!raw) continue;
    const lines = stripComments(raw).split("\n");

    for (let i = 0; i < lines.length; i++) {
      if (alreadyFound + findings.length >= MAX_FINDINGS) break;
      if (!callSite.test(lines[i])) continue;

      const windowStart = Math.max(0, i - LOOKBACK_LINES);
      const window = lines.slice(windowStart, i).join("\n");
      if (!loopMarker.test(window)) continue;

      findings.push({
        id: `reliability.n-plus-one-query:${file}:${i + 1}`,
        checkId: "reliability.n-plus-one-query",
        domain: "reliability",
        title: "possible N+1 database query",
        detail: `${file}:${i + 1} calls a database/ORM method inside what looks like a loop. If this runs once per item in a collection, it can turn one page load into dozens or hundreds of individual queries.`,
        severity: 6,
        confidence: 0.4,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Batches this into a single query.",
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
  if (!(await allDependencyNames(repo)).has("@prisma/client")) return [];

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
    // "**/" prefixed so this still finds a monorepo-nested app's own
    // .env.example, not just one at the scanned root.
    const envExampleFiles = await repo.glob(["**/.env.example"]);
    for (const path of envExampleFiles) {
      const envExample = await repo.readFile(path);
      if (envExample && POOLING_MARKER.test(stripCStyleComments(envExample))) {
        hasPoolingMarker = true;
        break;
      }
    }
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
      severity: 6,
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

async function findMissingSqlAlchemyPooling(repo: RepoHandle): Promise<Finding[]> {
  if (!repo.pythonRequirements.has("sqlalchemy")) return [];

  const files = await repo.glob(["**/*.py", "!**/test_*.py", "!**/*_test.py"]);
  const engineFiles: string[] = [];
  for (const file of files) {
    const raw = await repo.readFile(file);
    if (raw && /create_engine\s*\(/.test(stripPythonComments(raw))) engineFiles.push(file);
  }
  if (engineFiles.length === 0) return [];

  // Comments must be stripped before marker-matching — a comment merely
  // mentioning pooling would otherwise read as it already being configured.
  let hasPoolingMarker = false;
  for (const file of engineFiles) {
    const content = await repo.readFile(file);
    if (content && SQLALCHEMY_POOLING_MARKER.test(stripPythonComments(content))) {
      hasPoolingMarker = true;
      break;
    }
  }
  if (hasPoolingMarker) return [];

  return [
    {
      id: "reliability.n-plus-one-query:missing-sqlalchemy-pooling",
      checkId: "reliability.n-plus-one-query",
      domain: "reliability",
      title: "SQLAlchemy with no visible connection-pooling configuration",
      detail:
        "This repo uses SQLAlchemy's create_engine() with no pool_size/pool_pre_ping/NullPool/pgbouncer marker found nearby. On a serverless deploy, each function invocation can open its own DB connection — without pooling, real traffic can exhaust your database's connection limit. This can't be fully verified from a repo scan alone — confirm your actual deploy target and connection settings.",
      severity: 6,
      confidence: 0.3,
      applicability: 1,
      remediationTier: "red",
      remediation: {
        summary: "Confirm connection pooling is configured for your deploy target (e.g. PgBouncer, or a small pool_size with pool_pre_ping for serverless).",
        fixAvailable: false,
        guidance:
          "For a serverless deploy, pass pool_size/max_overflow tuned to your concurrency, or use NullPool with an external pooler like PgBouncer/RDS Proxy so short-lived function invocations don't each hold their own connection.",
      },
    },
  ];
}
