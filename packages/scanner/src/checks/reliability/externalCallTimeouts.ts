import type { Check, CheckInput, Finding } from "@readiness/core";

const SOURCE_GLOB = ["**/*.{ts,tsx,js,jsx}", "!**/*.test.*", "!**/*.spec.*", "!dist/**", "!.next/**"];
const CALL_SITE = /\b(fetch|axios(?:\.(?:get|post|put|delete|patch))?)\s*\(/;
const NEARBY_TIMEOUT_MARKERS = /(AbortController|signal\s*:|timeout\s*:|\.timeout\()/;
const CONTEXT_WINDOW = 2;
const MAX_FINDINGS = 15;

export const externalCallTimeoutsCheck: Check = {
  id: "reliability.external-call-no-timeout",
  domain: "reliability",
  title: "External call without a visible timeout/retry",
  description:
    "Heuristic grep for fetch()/axios() call sites with no nearby AbortController/timeout/signal — verify manually, a shared HTTP client wrapper elsewhere would make this a false positive.",
  requires: ["repo"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];

    const files = await input.repo.glob(SOURCE_GLOB);
    const findings: Finding[] = [];

    for (const file of files) {
      if (findings.length >= MAX_FINDINGS) break;
      const content = await input.repo.readFile(file);
      if (!content) continue;

      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (findings.length >= MAX_FINDINGS) break;
        if (!CALL_SITE.test(lines[i])) continue;

        const windowStart = Math.max(0, i - CONTEXT_WINDOW);
        const windowEnd = Math.min(lines.length, i + CONTEXT_WINDOW + 1);
        const context = lines.slice(windowStart, windowEnd).join("\n");
        if (NEARBY_TIMEOUT_MARKERS.test(context)) continue;

        findings.push({
          id: `reliability.external-call-no-timeout:${file}:${i + 1}`,
          checkId: "reliability.external-call-no-timeout",
          domain: "reliability",
          title: "External call with no visible timeout",
          detail: `${file}:${i + 1} calls out to an external service with no AbortController/timeout/signal nearby. If that service hangs, this request can hang indefinitely.`,
          severity: 3,
          confidence: 0.45,
          applicability: 1,
          remediationTier: "yellow",
          remediation: {
            summary: "Add a timeout (e.g. AbortSignal.timeout(5000)) to this call.",
            fixAvailable: false,
            guidance: "fetch(url, { signal: AbortSignal.timeout(5000) }) — or the equivalent timeout option for your HTTP client — and handle the abort error explicitly.",
          },
          locator: { file, line: i + 1 },
        });
      }
    }

    return findings;
  },
};
