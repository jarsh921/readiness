import type { Check, CheckInput, Ecosystem, Finding } from "@readiness/core";

interface LanguagePattern {
  ecosystem: Ecosystem;
  globs: string[];
  callSite: RegExp;
  timeoutMarkers: RegExp;
}

const LANGUAGE_PATTERNS: LanguagePattern[] = [
  {
    ecosystem: "npm",
    globs: ["**/*.{ts,tsx,js,jsx}", "!**/*.test.*", "!**/*.spec.*", "!dist/**", "!.next/**"],
    callSite: /\b(fetch|axios(?:\.(?:get|post|put|delete|patch))?)\s*\(/,
    timeoutMarkers: /(AbortController|signal\s*:|timeout\s*:|\.timeout\()/,
  },
  {
    ecosystem: "pip",
    globs: ["**/*.py", "!**/test_*.py", "!**/*_test.py"],
    callSite: /\b(requests\.(get|post|put|delete|patch|head|request)|httpx\.(get|post|put|delete|patch|request)|urllib\.request\.urlopen)\s*\(/,
    timeoutMarkers: /timeout\s*=/,
  },
];

const CONTEXT_WINDOW = 2;
const MAX_FINDINGS = 15;

export const externalCallTimeoutsCheck: Check = {
  id: "reliability.external-call-no-timeout",
  domain: "reliability",
  title: "External call without a visible timeout/retry",
  description:
    "Heuristic grep for fetch()/axios()/requests./httpx. call sites with no nearby timeout marker — verify manually, a shared HTTP client wrapper elsewhere would make this a false positive.",
  requires: ["repo"],
  applicableEcosystems: ["npm", "pip"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];
    const repo = input.repo;

    const findings: Finding[] = [];
    const activePatterns = LANGUAGE_PATTERNS.filter((p) => input.ctx.passiveSignals.detectedEcosystems.includes(p.ecosystem));

    for (const pattern of activePatterns) {
      if (findings.length >= MAX_FINDINGS) break;
      const files = await repo.glob(pattern.globs);

      for (const file of files) {
        if (findings.length >= MAX_FINDINGS) break;
        const content = await repo.readFile(file);
        if (!content) continue;

        const lines = content.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (findings.length >= MAX_FINDINGS) break;
          if (!pattern.callSite.test(lines[i])) continue;

          const windowStart = Math.max(0, i - CONTEXT_WINDOW);
          const windowEnd = Math.min(lines.length, i + CONTEXT_WINDOW + 1);
          const context = lines.slice(windowStart, windowEnd).join("\n");
          if (pattern.timeoutMarkers.test(context)) continue;

          findings.push({
            id: `reliability.external-call-no-timeout:${file}:${i + 1}`,
            checkId: "reliability.external-call-no-timeout",
            domain: "reliability",
            title: "External call with no visible timeout",
            detail: `${file}:${i + 1} calls out to an external service with no timeout marker nearby. If that service hangs, this request can hang indefinitely.`,
            severity: 3,
            confidence: 0.45,
            applicability: 1,
            remediationTier: "yellow",
            remediation: {
              summary: "Add a timeout to this call.",
              fixAvailable: false,
              guidance:
                pattern.ecosystem === "pip"
                  ? "requests.get(url, timeout=5) — or the equivalent for your HTTP client — and handle the timeout exception explicitly."
                  : "fetch(url, { signal: AbortSignal.timeout(5000) }) — or the equivalent timeout option for your HTTP client — and handle the abort error explicitly.",
            },
            locator: { file, line: i + 1 },
          });
        }
      }
    }

    return findings;
  },
};
