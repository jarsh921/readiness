interface PathPattern {
  regex: RegExp;
  reason: string;
}

interface ContentMarker {
  needle: string;
  reason: string;
}

const PATH_PATTERNS: PathPattern[] = [
  { regex: /auth|login|session|oauth/i, reason: "path suggests authentication/session handling" },
  { regex: /payment|billing|checkout|subscription|refund/i, reason: "path suggests payment handling" },
  { regex: /webhook/i, reason: "path suggests a webhook handler" },
  { regex: /admin|permission|role/i, reason: "path suggests admin/authorization logic" },
  { regex: /rls|polic(?:y|ies)/i, reason: "path suggests access-control policy logic" },
  { regex: /jwt|token|credential|password/i, reason: "path suggests credential/token handling" },
];

// Extends passiveSignals.ts's dependency vocabulary with content markers specific
// enough to indicate this exact file (not just the repo) touches sensitive logic.
const CONTENT_MARKERS: ContentMarker[] = [
  { needle: "@supabase/supabase-js", reason: "imports the Supabase client" },
  { needle: "firebase-admin", reason: "imports the Firebase admin SDK" },
  { needle: "stripe", reason: "references Stripe" },
  { needle: "constructEvent", reason: "verifies a webhook signature (constructEvent)" },
  { needle: "jsonwebtoken", reason: "imports jsonwebtoken" },
  { needle: "next-auth", reason: "imports next-auth" },
  { needle: "bcrypt", reason: "imports bcrypt" },
];

export interface FileSensitivity {
  sensitive: boolean;
  reasons: string[];
}

/** Per-file security/data-sensitivity heuristic — path- and content-based, deliberately coarse. Never a security guarantee, only a signal for prioritizing what to test. */
export function classifyFileSensitivity(relPath: string, content?: string): FileSensitivity {
  const reasons: string[] = [];
  const normalized = relPath.replace(/\\/g, "/");

  for (const { regex, reason } of PATH_PATTERNS) {
    if (regex.test(normalized)) reasons.push(reason);
  }

  if (content) {
    for (const { needle, reason } of CONTENT_MARKERS) {
      if (content.includes(needle)) reasons.push(reason);
    }
  }

  return { sensitive: reasons.length > 0, reasons };
}
