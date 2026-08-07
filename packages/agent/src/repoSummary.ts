import { basename } from "node:path/posix";
import type { RepoReader } from "@readiness/core";

const ROUTE_GLOBS = ["app/**/page.tsx", "app/**/route.ts", "pages/**/*.tsx", "src/app/**/page.tsx", "src/pages/**/*.tsx"];
// A zip/folder rooted at a monorepo (e.g. someone selected the whole repo
// instead of apps/web) won't match ROUTE_GLOBS at all, since the real app is
// nested a level or two down — fall back to the same shapes at any depth
// before giving up on route files entirely. Tried second, not merged into
// ROUTE_GLOBS itself, so a normal single-app repo's summary stays exactly as
// specific as before; this only kicks in when the root-relative search finds
// nothing.
const NESTED_ROUTE_GLOBS = [
  "**/app/**/page.tsx",
  "**/app/**/route.ts",
  "**/pages/**/*.tsx",
  "**/src/app/**/page.tsx",
  "**/src/pages/**/*.tsx",
];
const GENERIC_NODE_SOURCE_GLOBS = ["src/**/*.{ts,tsx,js,jsx}", "*.{ts,tsx,js,jsx}"];
const PYTHON_SOURCE_GLOBS = ["**/*.py"];
const ENTRYPOINT_FILENAMES = new Set(["app.tsx", "app.jsx", "app.ts", "app.js", "main.py"]);

const MAX_FILES_LISTED = 60;
const MAX_ENTRYPOINT_FILES = 2;
const MAX_ENTRYPOINT_CHARS = 3000;

/**
 * Used when there's no repo context at all — a URL-only hosted agent-test
 * with no zip uploaded. Found live: the previous version of this text
 * ("favoring... browsing main pages, using visible navigation") actively
 * primed the planner to assume a multi-page site with a real navigation
 * menu, producing flows like "navigate via main menu" and "explore internal
 * links" for apps that turned out to be a single page with anchor links
 * scrolling within that same page — every one of those flows failed, not
 * because the app was broken, but because the assumed page structure never
 * existed. The next fix (avoiding multi-*page* assumptions) still left room
 * for the planner to pivot to assuming a multi-*section* in-page anchor nav
 * instead ("in-page section navigation") — same root problem, one level
 * down. Without repo evidence there's no way to know which shape a given
 * app is, so this should stop assuming either way and push toward flows
 * that don't presuppose page count or in-page section structure at all.
 */
export const NO_REPO_CONTEXT_SUMMARY =
  "No repo source is available for this scan — plan flows based only on what you observe on the live page itself, not assumptions about typical website structure. " +
  "Many real apps and tools are a single page with one primary feature and, at most, one or two anchor links that scroll within that same page — not separate destination pages, and not a multi-section anchor nav (Features/Pricing/About-style) either. Do not assume a nav-looking link leads to a different page, and do not plan a flow like \"browse the main menu\", \"explore internal links and return home\", or \"in-page section navigation\" unless you can already see real evidence of that structure (multiple distinct pages, or multiple distinct anchor-linked sections). " +
  "Favor a flow that exercises whatever the page's main visible feature actually is (e.g. filling out and submitting its primary form) over generic navigation flows that assume a structure you haven't actually seen.";

/**
 * Builds the text summary fed into the planner's prompt. Takes a RepoReader
 * rather than a raw path so it works identically over a real local
 * directory, an in-memory zip upload, or (future) a GitHub tree — hard
 * excludes (node_modules, build output, etc.) are the reader's own
 * responsibility, not duplicated here.
 */
export async function buildRepoSummary(reader: RepoReader): Promise<string> {
  const pkg = await readPackageJson(reader);

  // Sorted for determinism — glob's underlying directory-traversal order
  // isn't guaranteed stable across runs/platforms, and this listing feeds
  // directly into the planner's prompt (and, before, a byte-exact test
  // snapshot), so a stable order matters more than traversal-native order.
  let files = (await reader.glob(ROUTE_GLOBS)).sort();
  let label = "Route files";

  if (files.length === 0) {
    files = (await reader.glob(NESTED_ROUTE_GLOBS)).sort();
    if (files.length > 0) label = "Route files (nested under a subdirectory — likely a monorepo)";
  }

  if (files.length === 0) {
    // No Next.js-shaped route files anywhere — not necessarily a problem,
    // just not a Next.js app (a Vite SPA, a FastAPI service, ...). Fall back
    // to a broader source listing so the planner has SOME real signal
    // instead of guessing generic boilerplate. Found live: without this,
    // planning against a custom Vite app hallucinated a stock create-vite
    // starter's "counter button" and "docs links" flows instead of what was
    // actually on the page.
    const isPython = (await reader.glob(["requirements*.txt"])).length > 0;
    files = (await reader.glob(isPython ? PYTHON_SOURCE_GLOBS : GENERIC_NODE_SOURCE_GLOBS)).sort();
    label = "Source files";
  }

  const lines = [
    `App name: ${pkg.name ?? "(unknown)"}`,
    pkg.description ? `Description: ${pkg.description}` : undefined,
    "",
    `${label} (${files.length}${files.length > MAX_FILES_LISTED ? `, showing first ${MAX_FILES_LISTED}` : ""}):`,
    ...files.slice(0, MAX_FILES_LISTED).map((f) => `  ${f}`),
  ].filter((line): line is string => line !== undefined);

  const entrypoints = await readEntrypointExcerpts(reader, files);
  if (entrypoints.length > 0) {
    lines.push("", "Key file contents (ground flow planning in what's actually there, not assumed boilerplate):");
    for (const { file, content } of entrypoints) {
      lines.push("", `--- ${file} ---`, content);
    }
  }

  return lines.join("\n");
}

async function readEntrypointExcerpts(reader: RepoReader, files: string[]): Promise<Array<{ file: string; content: string }>> {
  const namedEntrypoints = files.filter((f) => ENTRYPOINT_FILENAMES.has(basename(f).toLowerCase()));

  // Next.js app/pages-router repos have no "app.tsx"-style single entrypoint
  // — the closest equivalent is the shortest/most-root page.tsx, since
  // that's what actually renders first. Without this, the planner only ever
  // saw a bare list of route *paths* (e.g. "app/page.tsx") and never the
  // page's real JSX — exactly the gap that let it hallucinate a multi-step
  // wizard for what's actually a single-page app with results rendered
  // inline.
  const routeEntrypoints = files
    .filter((f) => /(^|\/)page\.(tsx|jsx|ts|js)$/.test(f))
    .sort((a, b) => a.split("/").length - b.split("/").length);

  const candidates = [...namedEntrypoints, ...routeEntrypoints].slice(0, MAX_ENTRYPOINT_FILES);

  const results: Array<{ file: string; content: string }> = [];
  for (const file of candidates) {
    const raw = await reader.readFile(file);
    if (raw === undefined) continue;
    const content = raw.length > MAX_ENTRYPOINT_CHARS ? `${raw.slice(0, MAX_ENTRYPOINT_CHARS)}\n... (truncated)` : raw;
    results.push({ file, content });
  }
  return results;
}

async function readPackageJson(reader: RepoReader): Promise<{ name?: string; description?: string }> {
  const raw = await reader.readFile("package.json");
  if (raw === undefined) return {};
  try {
    return JSON.parse(raw) as { name?: string; description?: string };
  } catch {
    return {};
  }
}
