/**
 * Directories/patterns no repo reader (local fs, zip upload, future GitHub)
 * should ever scan into — build output and dependency caches produce huge
 * amounts of noise (or, for `target/`, thousands of shaded pom.xml copies)
 * with zero signal for these checks. Single source of truth so local/CLI,
 * zip-upload, and future GitHub-backed reading stay consistent.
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
