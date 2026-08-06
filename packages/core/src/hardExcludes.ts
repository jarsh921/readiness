/**
 * Directories/patterns no repo reader (local fs, zip upload, GitHub, or the
 * browser-side folder-picker in apps/hosted) should ever scan into — build
 * output and dependency caches produce huge amounts of noise (or, for
 * `target/`, thousands of shaded pom.xml copies) with zero signal for these
 * checks. Single source of truth so local/CLI, zip-upload, GitHub-backed
 * reading, and client-side pre-filtering all stay consistent. Lives in
 * `core` (not `scanner`) specifically so the browser bundle can import it
 * without pulling in scanner's Node-only dependencies (playwright-core, fs).
 */
export const HARD_EXCLUDE_PATTERNS = [
  "**/node_modules/**",
  "**/.git/**",
  "**/target/**", // Maven build output
  "**/venv/**",
  "**/.venv/**",
  "**/env/**",
  "**/__pycache__/**",
  "**/*.egg-info/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/coverage/**",
];

/** Same patterns, negated for globby's ignore-via-negation convention. */
export const HARD_EXCLUDE_GLOBBY_IGNORES = HARD_EXCLUDE_PATTERNS.map((p) => `!${p}`);

/**
 * Plain directory *names* (not glob patterns) matching the same set, for
 * consumers that just need a cheap "is any path segment one of these"
 * check — no glob engine on hand or needed (e.g. the browser folder-picker,
 * which filters a plain FileList before ever building a zip).
 */
export const HARD_EXCLUDE_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "target",
  "venv",
  ".venv",
  "env",
  "__pycache__",
  "dist",
  "build",
  ".next",
  "coverage",
]);
