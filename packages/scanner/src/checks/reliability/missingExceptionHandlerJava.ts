import type { Check, CheckInput, Finding } from "@readiness/core";
import { stripCStyleComments } from "../../util/stripComments.js";

const CONTROLLER_ADVICE = /@(RestControllerAdvice|ControllerAdvice)\b/;
// Best-effort locator, not part of the core detection above: a controller
// with no centralized handler is exactly the file where an unhandled
// exception would actually surface, so it's a genuinely meaningful place to
// point at — not just a manifest/entrypoint file for consistency's sake.
const CONTROLLER_ANNOTATION = /@(RestController|Controller)\b/;

export const missingExceptionHandlerJavaCheck: Check = {
  id: "reliability.missing-exception-handler-java",
  domain: "reliability",
  title: "no Spring global exception handler found",
  description:
    "Spring-specific: checks for @ControllerAdvice/@RestControllerAdvice. Self-gates on an org.springframework dependency being present — a plain Maven/Gradle library with no web layer won't be flagged.",
  requires: ["repo"],
  applicableEcosystems: ["maven", "gradle"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];

    const isSpring =
      [...input.repo.mavenAllCoordinates].some((coord) => coord.startsWith("org.springframework")) ||
      [...input.repo.gradleAllCoordinates].some((coord) => coord.startsWith("org.springframework"));
    if (!isSpring) return [];

    const javaFiles = await input.repo.glob(["**/*.java", "**/*.kt"]);
    let firstControllerFile: string | undefined;

    for (const file of javaFiles) {
      const content = await input.repo.readFile(file);
      if (!content) continue;
      const stripped = stripCStyleComments(content);
      if (CONTROLLER_ADVICE.test(stripped)) return [];
      if (!firstControllerFile && CONTROLLER_ANNOTATION.test(stripped)) firstControllerFile = file;
    }

    return [
      {
        id: "reliability.missing-exception-handler-java:1",
        checkId: "reliability.missing-exception-handler-java",
        domain: "reliability",
        title: "no Spring global exception handler found",
        detail:
          "This looks like a Spring project (org.springframework dependency present) with no @ControllerAdvice/@RestControllerAdvice class found. Unhandled exceptions in a controller fall through to Spring's default error response instead of a controlled, consistent error shape.",
        severity: 6,
        confidence: 0.7,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Adds a @RestControllerAdvice class with @ExceptionHandler methods for your app's exception types.",
          fixAvailable: false,
          guidance: "A single @RestControllerAdvice class centralizing @ExceptionHandler methods gives you consistent error responses and a place to log unhandled exceptions.",
        },
        locator: firstControllerFile ? { file: firstControllerFile } : undefined,
      },
    ];
  },
};
