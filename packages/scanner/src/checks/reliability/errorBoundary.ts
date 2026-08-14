import type { Check, CheckInput, Finding } from "@readiness/core";

// "**/" prefixed so this still finds the file when someone zips/selects a
// whole monorepo instead of the specific app directory (e.g. apps/web/app/
// error.tsx) — the app itself doesn't have to sit at the scanned root.
const NEXT_ERROR_FILES = [
  "**/app/error.tsx",
  "**/app/error.jsx",
  "**/app/error.js",
  "**/src/app/error.tsx",
  "**/src/app/error.jsx",
  "**/src/app/error.js",
];

export const errorBoundaryCheck: Check = {
  id: "reliability.missing-error-boundary",
  domain: "reliability",
  title: "No global error boundary/handler",
  description: "Checks for a Next.js app/error.tsx (or a generic React ErrorBoundary) so unhandled render errors don't crash to a blank page.",
  requires: ["repo"],
  applicableEcosystems: ["npm"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.repo) return [];

    if (input.ctx.passiveSignals.detectedFramework === "next") {
      const found = await input.repo.glob(NEXT_ERROR_FILES);
      if (found.length > 0) return [];

      return [nextFinding()];
    }

    const candidateFiles = await input.repo.glob(["**/*ErrorBoundary*.{ts,tsx,js,jsx}"]);
    if (candidateFiles.length > 0) return [];

    return [genericFinding()];
  },
};

function nextFinding(): Finding {
  return {
    id: "reliability.missing-error-boundary:next",
    checkId: "reliability.missing-error-boundary",
    domain: "reliability",
    title: "No app/error.tsx found",
    detail: "This looks like a Next.js App Router project with no app/error.tsx. Unhandled errors in a route will crash to a blank/default error page instead of a graceful fallback.",
    severity: 6,
    confidence: 0.85,
    applicability: 1,
    remediationTier: "green",
    remediation: {
      summary: "Adds a global app/error.tsx boundary.",
      fixAvailable: true,
      guidance: "Run with --fix --repo <path> to scaffold a standard app/error.tsx.",
    },
    locator: { file: "app/error.tsx" },
  };
}

function genericFinding(): Finding {
  return {
    id: "reliability.missing-error-boundary:generic",
    checkId: "reliability.missing-error-boundary",
    domain: "reliability",
    title: "No React ErrorBoundary found",
    detail: "No component matching *ErrorBoundary* was found. Heuristic only — verify manually if error boundaries live under a different name.",
    severity: 6,
    confidence: 0.5,
    applicability: 1,
    remediationTier: "yellow",
    remediation: {
      summary: "Add a top-level React ErrorBoundary around the app.",
      fixAvailable: false,
      guidance: "Wrap your root component with a class component implementing componentDidCatch/getDerivedStateFromError, or an equivalent library like react-error-boundary.",
    },
  };
}
