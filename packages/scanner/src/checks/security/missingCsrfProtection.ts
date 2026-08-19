import type { Check, CheckInput, Finding, RepoHandle } from "@readiness/core";
import { stripCStyleComments, stripPythonComments } from "../../util/stripComments.js";

const APP_ROUTER_GLOBS = ["app/api/**/route.ts", "app/api/**/route.js"];
const PAGES_ROUTER_GLOBS = ["pages/api/**/*.ts", "pages/api/**/*.js"];
const MIDDLEWARE_FILE = "middleware.ts";

const MUTATING_EXPORT = /export\s+(async\s+)?function\s+(POST|PUT|DELETE|PATCH)\b/;
// Deliberately narrow: only routes that read a session cookie for auth are
// candidates. JSON-only/bearer-token APIs (the majority of modern apps) are
// largely CSRF-immune since CSRF specifically exploits the browser
// auto-attaching cookies — flagging those would be exactly the
// undifferentiated noise this project avoids elsewhere.
const SESSION_COOKIE_AUTH = /cookies\(\)|req\.cookies|getServerSession|next-auth/i;
const CSRF_MARKER = /csrf|csrfToken|sameSite|next-csrf|csrf-csrf|edge-csrf/i;

// Flask/FastAPI/aiohttp have no built-in CSRF protection (unlike Django/
// Spring Security, which enable it by default — see the maven branch
// below), so this ecosystem uses the exact same absence-based shape as npm.
// "routes" covers aiohttp's RouteTableDef convention alongside FastAPI's
// app/router and Flask's methods=[...] — see missingRateLimit.ts's
// identical pattern for the real repo this was confirmed against.
const PY_GLOBS = ["**/*.py", "!**/test_*.py", "!**/*_test.py"];
const MUTATING_ROUTE_PY = /@(?:app|router|routes)\.(post|put|delete|patch)\s*\(|methods\s*=\s*\[[^\]]*["'](?:POST|PUT|DELETE|PATCH)["']/i;
const SESSION_AUTH_PY = /request\.session|session\[/i;

// Spring Security enables CSRF protection by DEFAULT for session-based auth
// — unlike npm/pip, "no marker found" is the normal, safe state here, not a
// risk signal. The real risk is an EXPLICIT opt-out, so this branch is
// structurally inverted from the other two: only fires when spring-security
// is actually a dependency (nothing to have an opinion about otherwise) AND
// a .csrf(...) call site is paired with "disable" nearby — covers
// .csrf().disable(), .csrf(csrf -> csrf.disable()), and
// .csrf(AbstractHttpConfigurer::disable) without enumerating every DSL form.
const JAVA_GLOBS = ["**/*.java", "**/*.kt", "!**/target/**", "!**/build/**"];
const CSRF_CONFIG_JAVA = /\.csrf\s*\(/;
const DISABLE_JAVA = /disable/i;
const CSRF_DISABLE_CONTEXT_WINDOW = 2;

export const missingCsrfProtectionCheck: Check = {
  id: "security.missing-csrf-protection",
  domain: "security",
  title: "session-cookie-authenticated route with no visible CSRF protection",
  description:
    "Heuristic: only flags a mutating route that reads a session cookie for auth (rather than a bearer token) AND has no CSRF marker anywhere in the file or a root middleware.ts. Deliberately narrow — JSON-only/bearer-token APIs are largely CSRF-immune and are not flagged.",
  requires: ["repo"],
  applicableEcosystems: ["npm", "pip", "maven", "gradle"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;
    const ecosystems = input.ctx.passiveSignals.detectedEcosystems;

    const findings: Finding[] = [];

    // Comments must be stripped before marker-matching — a "// TODO: add
    // CSRF protection here" note would otherwise read as protection present,
    // the exact false-negative stripCStyleComments exists to prevent.
    if (ecosystems.includes("npm")) {
      const rawMiddleware = await repo.readFile(MIDDLEWARE_FILE);
      const middlewareContent = rawMiddleware ? stripCStyleComments(rawMiddleware) : "";

      const appRouterFiles = await repo.glob(APP_ROUTER_GLOBS);
      for (const file of appRouterFiles) {
        const raw = await repo.readFile(file);
        if (!raw) continue;
        const content = stripCStyleComments(raw);
        if (!MUTATING_EXPORT.test(content)) continue;
        if (!isCandidate(content, middlewareContent)) continue;
        findings.push(csrfFinding(file));
      }

      const pagesRouterFiles = await repo.glob(PAGES_ROUTER_GLOBS);
      for (const file of pagesRouterFiles) {
        const raw = await repo.readFile(file);
        if (!raw) continue;
        const content = stripCStyleComments(raw);
        if (!isCandidate(content, middlewareContent)) continue;
        findings.push(csrfFinding(file));
      }
    }

    if (ecosystems.includes("pip")) {
      const files = await repo.glob(PY_GLOBS);
      for (const file of files) {
        const raw = await repo.readFile(file);
        if (!raw) continue;
        const content = stripPythonComments(raw);
        if (!MUTATING_ROUTE_PY.test(content)) continue;
        if (!SESSION_AUTH_PY.test(content)) continue;
        if (CSRF_MARKER.test(content)) continue;
        findings.push(csrfFinding(file));
      }
    }

    if (ecosystems.includes("maven") || ecosystems.includes("gradle")) {
      findings.push(...(await findMavenCsrfDisabledFindings(repo)));
    }

    return findings;
  },
};

function isCandidate(content: string, middlewareContent: string): boolean {
  if (!SESSION_COOKIE_AUTH.test(content)) return false;
  if (CSRF_MARKER.test(content) || CSRF_MARKER.test(middlewareContent)) return false;
  return true;
}

async function findMavenCsrfDisabledFindings(repo: RepoHandle): Promise<Finding[]> {
  // The conventional Spring Boot starter coordinate is
  // "spring-boot-starter-security" — it does NOT contain "spring-security"
  // as a contiguous substring, so that alone would miss the most common way
  // Spring Security gets added. Direct spring-security-* artifacts (added
  // without the starter) are covered by the same "spring-security" check.
  // Checks both Maven and Gradle coordinate sets — this same detection
  // (and everything below it) is reused for both ecosystems' Java/Kotlin
  // Spring Security projects.
  const isSpringSecurityCoord = (c: string) => c.includes("spring-security") || c.includes("starter-security") || c.startsWith("org.springframework.security");
  const hasSpringSecurity = [...repo.mavenAllCoordinates].some(isSpringSecurityCoord) || [...repo.gradleAllCoordinates].some(isSpringSecurityCoord);
  if (!hasSpringSecurity) return [];

  const findings: Finding[] = [];
  const files = await repo.glob(JAVA_GLOBS);
  for (const file of files) {
    const raw = await repo.readFile(file);
    if (!raw) continue;
    const lines = stripCStyleComments(raw).split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!CSRF_CONFIG_JAVA.test(lines[i])) continue;
      const windowStart = Math.max(0, i - CSRF_DISABLE_CONTEXT_WINDOW);
      const windowEnd = Math.min(lines.length, i + CSRF_DISABLE_CONTEXT_WINDOW + 1);
      const window = lines.slice(windowStart, windowEnd).join("\n");
      if (!DISABLE_JAVA.test(window)) continue;
      findings.push(csrfDisabledFindingJava(file));
      break; // one finding per file is enough, matches the other branches' shape
    }
  }
  return findings;
}

function csrfFinding(file: string): Finding {
  return {
    id: `security.missing-csrf-protection:${file}`,
    checkId: "security.missing-csrf-protection",
    domain: "security",
    title: "session-cookie-authenticated route with no visible CSRF protection",
    detail: `${file} authenticates via a session cookie but has no CSRF marker anywhere in the file or a root middleware.ts. If this endpoint only accepts JSON via an explicit Authorization header rather than an auto-attached session cookie, this is likely a false positive — CSRF specifically targets cookie-authenticated requests.`,
    severity: 6,
    confidence: 0.4,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Adds CSRF protection to this route, or confirms SameSite cookie settings already cover it.",
      fixAvailable: false,
      guidance:
        'Set the session cookie\'s SameSite attribute to "lax" or "strict" (blocks most cross-site submissions), or add an explicit CSRF token check (e.g. via edge-csrf or csrf-csrf) for stronger protection.',
    },
    locator: { file },
  };
}

function csrfDisabledFindingJava(file: string): Finding {
  return {
    id: `security.missing-csrf-protection:${file}`,
    checkId: "security.missing-csrf-protection",
    domain: "security",
    title: "Spring Security CSRF protection explicitly disabled",
    detail: `${file} explicitly disables Spring Security's CSRF protection (.csrf().disable() or the lambda-DSL equivalent). Spring Security enables CSRF protection by default for session-based auth — disabling it removes that protection application-wide, not just for one route.`,
    severity: 8,
    confidence: 0.6,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Re-enables CSRF protection, or scopes the disable to only the routes that genuinely need it.",
      fixAvailable: false,
      guidance:
        "If this app has any session-cookie-authenticated endpoints, re-enable CSRF via .csrf(Customizer.withDefaults()) (or remove the disable call entirely) rather than disabling it application-wide. A stateless JSON API using only bearer tokens is the one case where disabling CSRF is usually intentional and correct.",
    },
    locator: { file },
  };
}
