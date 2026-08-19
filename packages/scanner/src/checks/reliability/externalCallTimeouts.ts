import type { Check, CheckInput, Ecosystem, Finding } from "@readiness/core";
import { stripCStyleComments, stripPythonComments } from "../../util/stripComments.js";
import { findObjectLiteralAfter } from "../../fix/braceMatch.js";

interface LanguagePattern {
  ecosystem: Ecosystem;
  globs: string[];
  callSite: RegExp;
  timeoutMarkers: RegExp;
  stripComments: (source: string) => string;
}

const LANGUAGE_PATTERNS: LanguagePattern[] = [
  {
    ecosystem: "npm",
    globs: ["**/*.{ts,tsx,js,jsx}", "!**/*.test.*", "!**/*.spec.*", "!dist/**", "!.next/**"],
    callSite: /\b(fetch|axios(?:\.(?:get|post|put|delete|patch))?)\s*\(/,
    timeoutMarkers: /(AbortController|signal\s*:|timeout\s*:|\.timeout\()/,
    stripComments: stripCStyleComments,
  },
  {
    ecosystem: "pip",
    globs: ["**/*.py", "!**/test_*.py", "!**/*_test.py"],
    callSite: /\b(requests\.(get|post|put|delete|patch|head|request)|httpx\.(get|post|put|delete|patch|request)|urllib\.request\.urlopen)\s*\(/,
    timeoutMarkers: /timeout\s*=/,
    stripComments: stripPythonComments,
  },
];

const CONTEXT_WINDOW = 2;
const MAX_FINDINGS = 15;

// A line like `"...describes fetch()/axios() call sites..."` (e.g. this very
// file's own `description` field) contains the literal token "fetch(" inside
// a quoted string, not a real call — masking quoted spans before matching
// callSite prevents the check from flagging its own prose about itself.
// Single-line only, matching the rest of this checker's per-line model; a
// template literal spanning multiple lines isn't tracked across lines.
function maskStringLiterals(line: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\") {
        out += "  ";
        i++;
        continue;
      }
      out += ch === quote ? ch : " ";
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

// Catches the common `fetch(url, requestOptions)` / `requests.get(url, opts)`
// shape — a bare identifier passed as an argument, as opposed to an inline
// object literal (which the ±2-line NEARBY_TIMEOUT_MARKERS check already
// catches fine).
const IDENTIFIER_ARG = /\([^,()]*,\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*[,)]/;
const PROXIMITY_WINDOW = 100;

/**
 * A shared options/client variable configured with a timeout elsewhere in
 * the file (e.g. `const requestOptions = { timeout: 5000 };` used across
 * many call sites) shouldn't get flagged at every call site just because
 * the timeout isn't textually adjacent to THIS particular call. Checks
 * whether the identifier's own definition mentions "timeout" nearby,
 * anywhere in the file — not just within the call's own ±2-line window.
 */
function hasTimeoutNearIdentifier(fileContent: string, identifier: string): boolean {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const proximity = new RegExp(`${escaped}[\\s\\S]{0,${PROXIMITY_WINDOW}}timeout|timeout[\\s\\S]{0,${PROXIMITY_WINDOW}}${escaped}`, "i");
  return proximity.test(fileContent);
}

/**
 * Handles the common `fetch(url, { ...multi-line request options... })`
 * shape when the object literal's own timeout marker (e.g. `signal:`) falls
 * outside the ±CONTEXT_WINDOW lines around the call site — a real, fairly
 * long options object easily spans more lines than that fixed window.
 * Skips a string/template first argument, then finds the true extent of a
 * trailing object-literal second argument via brace-matching (not another
 * fixed-line guess) and checks the WHOLE thing for a marker. Confirmed live
 * against a real repo (mov-eax-eax/dsh-token-anxiety) whose fetch() call had
 * a real AbortController-based timeout, but the `signal:` marker line sat 4
 * lines past the call site — outside the ±2 window, a false positive.
 */
function hasTimeoutInTrailingObjectArg(content: string, afterOpenParenIndex: number, timeoutMarkers: RegExp): boolean {
  let i = afterOpenParenIndex;
  while (i < content.length && /\s/.test(content[i])) i++;

  const quote = content[i];
  if (quote !== "'" && quote !== '"' && quote !== "`") return false; // only the simple string/template-first-arg shape is handled
  i++;
  while (i < content.length && content[i] !== quote) {
    if (content[i] === "\\") i++;
    i++;
  }
  i++; // past the closing quote

  while (i < content.length && /\s/.test(content[i])) i++;
  if (content[i] !== ",") return false;
  i++;

  const span = findObjectLiteralAfter(content, i);
  if (!span) return false;
  return timeoutMarkers.test(content.slice(span.openIndex, span.closeIndex + 1));
}

export const externalCallTimeoutsCheck: Check = {
  id: "reliability.external-call-no-timeout",
  domain: "reliability",
  title: "external call without a visible timeout/retry",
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
        const rawContent = await repo.readFile(file);
        if (!rawContent) continue;
        // Strip comments before matching — a comment mentioning "timeout"
        // or "AbortController" (even one describing that a call LACKS a
        // timeout) would otherwise skew the nearby-marker check.
        const content = pattern.stripComments(rawContent);

        const lines = content.split("\n");
        const lineOffsets: number[] = new Array(lines.length);
        for (let li = 0, offset = 0; li < lines.length; li++) {
          lineOffsets[li] = offset;
          offset += lines[li].length + 1; // +1 for the "\n" split() consumed
        }

        for (let i = 0; i < lines.length; i++) {
          if (findings.length >= MAX_FINDINGS) break;
          const callMatch = pattern.callSite.exec(maskStringLiterals(lines[i]));
          if (!callMatch) continue;

          const windowStart = Math.max(0, i - CONTEXT_WINDOW);
          const windowEnd = Math.min(lines.length, i + CONTEXT_WINDOW + 1);
          const context = lines.slice(windowStart, windowEnd).join("\n");
          if (pattern.timeoutMarkers.test(context)) continue;

          const identifierArg = IDENTIFIER_ARG.exec(lines[i])?.[1];
          if (identifierArg && hasTimeoutNearIdentifier(content, identifierArg)) continue;

          const afterOpenParenIndex = lineOffsets[i] + callMatch.index + callMatch[0].length;
          if (hasTimeoutInTrailingObjectArg(content, afterOpenParenIndex, pattern.timeoutMarkers)) continue;

          findings.push({
            id: `reliability.external-call-no-timeout:${file}:${i + 1}`,
            checkId: "reliability.external-call-no-timeout",
            domain: "reliability",
            title: "external call with no visible timeout",
            detail: `${file}:${i + 1} calls out to an external service with no timeout marker nearby. If that service hangs, this request can hang indefinitely.`,
            severity: 6,
            confidence: 0.45,
            applicability: 1,
            remediationTier: "yellow",
            remediation: {
              summary: "Adds a timeout to this call.",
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
