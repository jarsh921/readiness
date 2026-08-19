import type { Check, CheckInput, Finding } from "@readiness/core";
import { scanForSecrets, type SecretMatch } from "../../secrets/patterns.js";

const MAX_SCRIPTS_TO_SCAN = 20;
const SCRIPT_SRC = /<script[^>]+src=["']([^"']+)["']/gi;

export const exposedSecretsCheck: Check = {
  id: "security.exposed-secrets",
  domain: "security",
  title: "exposed secret in shipped frontend code",
  description:
    "Scans the live page and same-origin JS bundles for hardcoded API keys/secrets. Served pages should be from a production build (`next build && next start`), not dev mode.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const home = await input.live.fetchPage("/");
    const matches: Array<{ match: SecretMatch; sourceUrl: string }> = scanForSecrets(home.body).map((match) => ({
      match,
      sourceUrl: input.live!.baseUrl,
    }));

    const scriptSrcs = extractSameOriginScriptSrcs(home.body, input.live.baseUrl).slice(0, MAX_SCRIPTS_TO_SCAN);
    for (const src of scriptSrcs) {
      try {
        const script = await input.live.fetchPage(src);
        for (const match of scanForSecrets(script.body)) {
          matches.push({ match, sourceUrl: new URL(src, input.live.baseUrl).toString() });
        }
      } catch {
        // unreachable script, skip
      }
    }

    const seen = new Set<string>();
    const findings: Finding[] = [];
    for (const { match, sourceUrl } of matches) {
      const dedupeKey = `${match.type}:${match.redacted}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      findings.push({
        id: `security.exposed-secrets:${dedupeKey}`,
        checkId: "security.exposed-secrets",
        domain: "security",
        title: `possible exposed secret (${match.type})`,
        detail: `Found a value shaped like a ${match.type.replace(/_/g, " ")} in shipped frontend code: ${match.redacted}. Anything shipped to the browser is visible to every visitor.`,
        severity: 10,
        confidence: match.confidence,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: `Moves this value server-side and references it via an environment variable (e.g. ${match.envVarName}).`,
          fixAvailable: true,
          guidance: `Run with --fix --repo <path> to scaffold ${match.envVarName} into .env.example. You still need to remove the hardcoded value from source and read it from process.env.${match.envVarName} server-side, then rotate the real credential if this was a live key.`,
        },
        locator: { url: sourceUrl },
        evidence: match.redacted,
      });
    }

    return findings;
  },
};

function extractSameOriginScriptSrcs(html: string, baseUrl: string): string[] {
  const origin = new URL(baseUrl).origin;
  const srcs: string[] = [];
  SCRIPT_SRC.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCRIPT_SRC.exec(html))) {
    try {
      const resolved = new URL(m[1], baseUrl);
      if (resolved.origin === origin) srcs.push(resolved.pathname + resolved.search);
    } catch {
      // ignore malformed script src
    }
  }
  return srcs;
}
