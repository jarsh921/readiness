import type { Check, CheckInput, Finding } from "@readiness/core";
import { stripCStyleComments } from "../../util/stripComments.js";
import { findServerEntryFileViaRepo } from "../../util/findServerEntryFile.js";

// Scoped to traditional long-running Node servers, not serverless/edge
// functions — a Vercel/Next.js API route already isolates one request's
// crash from every other request, so an unhandled rejection there doesn't
// take the whole app down the way it does in a persistent Express/Fastify/
// Koa/Hapi process. Detected via dependency presence, same approximation
// missingRateLimit.ts and inMemorySessionStore.ts already make.
const KNOWN_SERVER_FRAMEWORKS = ["express", "fastify", "koa", "@hapi/hapi", "restify"];

const SOURCE_GLOBS = ["**/*.js", "**/*.ts", "!**/node_modules/**", "!**/dist/**", "!**/build/**", "!**/*.test.ts", "!**/*.test.js"];
const HANDLER_MARKER = /process\.on\s*\(\s*["'](uncaughtException|unhandledRejection)["']/;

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

export const missingProcessCrashHandlerCheck: Check = {
  id: "reliability.missing-process-crash-handler",
  domain: "reliability",
  title: "No global uncaughtException/unhandledRejection handler",
  description: "For a traditional long-running Node server (Express/Fastify/Koa/Hapi), checks for a process.on('uncaughtException'/'unhandledRejection') handler — without one, a single unhandled error crashes the entire process, not just the request that triggered it.",
  requires: ["repo"],
  applicableEcosystems: ["npm"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    if (!input.ctx.passiveSignals.detectedEcosystems.includes("npm")) return [];
    // Next.js's own request isolation means this failure mode mostly
    // doesn't apply — skip rather than risk a nag that doesn't fit the
    // architecture.
    if (input.ctx.passiveSignals.detectedFramework === "next") return [];

    const deps = getDependencyNames(input.repo.packageJson);
    if (!KNOWN_SERVER_FRAMEWORKS.some((framework) => deps.has(framework))) return [];

    const files = await input.repo.glob(SOURCE_GLOBS);
    for (const file of files) {
      const raw = await input.repo.readFile(file);
      if (!raw) continue;
      if (HANDLER_MARKER.test(stripCStyleComments(raw))) return [];
    }

    // Best-effort for the locator shown to the user — the fix itself
    // (addProcessCrashHandler.ts) does its own independent lookup and
    // degrades to a clear "couldn't find it" skip if this comes back empty,
    // same as every other green-tier check whose fix can't always apply.
    const entryFile = await findServerEntryFileViaRepo(input.repo);

    return [
      {
        id: `reliability.missing-process-crash-handler:${entryFile ?? "package.json"}`,
        checkId: "reliability.missing-process-crash-handler",
        domain: "reliability",
        title: "No global uncaughtException/unhandledRejection handler",
        detail: "This looks like a traditional Node server (Express/Fastify/Koa/Hapi), but no process.on('uncaughtException') or process.on('unhandledRejection') handler was found anywhere in the repo. Without one, a single unhandled error anywhere in the app crashes the entire process — every in-flight request, not just the one that triggered it.",
        severity: 6,
        confidence: 0.5,
        applicability: 1,
        remediationTier: "green",
        remediation: {
          summary: "Add a top-level process.on('uncaughtException'/'unhandledRejection') handler that logs and exits cleanly.",
          fixAvailable: true,
          guidance: "Run with --fix --repo <path> to append a process.on('uncaughtException'/'unhandledRejection') handler to your server's entry file. At minimum, it should log the error (ideally to your error-monitoring tool) and exit the process so your process manager (PM2, systemd, a container orchestrator) can restart it cleanly — don't try to keep running after an uncaught exception, the process is in an unknown state.",
        },
        locator: { file: entryFile ?? "package.json" },
      },
    ];
  },
};
