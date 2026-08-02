import type { Check, CheckInput, Finding } from "@readiness/core";

const CONTROLLER_ADVICE = /@(RestControllerAdvice|ControllerAdvice)\b/;

export const missingExceptionHandlerJavaCheck: Check = {
  id: "reliability.missing-exception-handler-java",
  domain: "reliability",
  title: "No Spring global exception handler found",
  description:
    "Spring-specific: checks for @ControllerAdvice/@RestControllerAdvice. Self-gates on an org.springframework dependency being present — a plain Maven library with no web layer won't be flagged.",
  requires: ["repo"],
  applicableEcosystems: ["maven"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];

    const isSpring = [...input.repo.mavenAllCoordinates].some((coord) => coord.startsWith("org.springframework"));
    if (!isSpring) return [];

    const javaFiles = await input.repo.glob(["**/*.java"]);
    for (const file of javaFiles) {
      const content = await input.repo.readFile(file);
      if (content && CONTROLLER_ADVICE.test(stripComments(content))) return [];
    }

    return [
      {
        id: "reliability.missing-exception-handler-java:1",
        checkId: "reliability.missing-exception-handler-java",
        domain: "reliability",
        title: "No Spring global exception handler found",
        detail:
          "This looks like a Spring project (org.springframework dependency present) with no @ControllerAdvice/@RestControllerAdvice class found. Unhandled exceptions in a controller fall through to Spring's default error response instead of a controlled, consistent error shape.",
        severity: 3,
        confidence: 0.7,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Add a @RestControllerAdvice class with @ExceptionHandler methods for your app's exception types.",
          fixAvailable: false,
          guidance: "A single @RestControllerAdvice class centralizing @ExceptionHandler methods gives you consistent error responses and a place to log unhandled exceptions.",
        },
      },
    ];
  },
};

/**
 * A comment merely mentioning @ControllerAdvice (e.g. a "TODO: add
 * @ControllerAdvice" note) would otherwise cause a false negative — the
 * check would think it's handled when it isn't. Strips // and /* *\/
 * comments while tracking string-literal state so an annotation name
 * inside a string constant doesn't get mangled either.
 */
function stripComments(source: string): string {
  let out = "";
  let state: "code" | "string" | "char" | "lineComment" | "blockComment" = "code";

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];

    if (state === "lineComment") {
      if (ch === "\n") {
        state = "code";
        out += ch;
      }
      continue;
    }
    if (state === "blockComment") {
      if (ch === "*" && next === "/") {
        state = "code";
        i++;
      }
      continue;
    }
    if (state === "string" || state === "char") {
      out += ch;
      if (ch === "\\") {
        out += source[i + 1] ?? "";
        i++;
        continue;
      }
      if ((state === "string" && ch === '"') || (state === "char" && ch === "'")) state = "code";
      continue;
    }

    // state === "code"
    if (ch === "/" && next === "/") {
      state = "lineComment";
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "blockComment";
      i++;
      continue;
    }
    if (ch === '"') {
      state = "string";
      out += ch;
      continue;
    }
    if (ch === "'") {
      state = "char";
      out += ch;
      continue;
    }
    out += ch;
  }

  return out;
}
