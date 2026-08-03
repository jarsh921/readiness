import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import type { CrawlResult } from "@readiness/core";
import { localLaunchOptions, type ChromiumLaunch } from "./launchChromium.js";

const DEFAULT_MAX_PAGES = 25;
// Per-page axe-core run budget — bounds one slow/pathological page so it
// can't blow past apps/hosted's Vercel maxDuration across a full crawl.
const AXE_TIMEOUT_MS = 10_000;

// Resolved once at module load via node_modules resolution (not a hardcoded
// relative path), so this works regardless of monorepo hoisting depth.
const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf-8");

interface AxeViolation {
  id: string;
  impact: "critical" | "serious" | "moderate" | "minor" | null;
  help: string;
  helpUrl: string;
  nodes: unknown[];
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms)),
  ]);
}

/**
 * Same-origin crawl, run ONCE per scan and shared across every check that
 * needs it (brokenLinks, formValidation). Never submits forms — only
 * passive DOM inspection, since submitting a form on a live third-party app
 * risks real side effects (signups, emails, charges).
 *
 * Deliberately does NOT enforce the SSRF guard (urlGuard.ts) here — this
 * function is shared by the trusted local CLI/dashboard, where scanning
 * your own localhost dev server or an internal staging URL is completely
 * legitimate. The guard is the hosted app's job: apps/hosted's API route
 * calls checkUrlIsSafeToCrawl() before ever reaching runScan, since that's
 * the only caller with an untrusted, public-facing input.
 */
export async function crawlSite(baseUrl: string, opts: { maxPages?: number; chromiumLaunch?: ChromiumLaunch } = {}): Promise<CrawlResult> {
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
  const origin = new URL(baseUrl).origin;

  const { launchOptions } = opts.chromiumLaunch ?? (await localLaunchOptions());
  const browser = await chromium.launch(launchOptions);
  try {
    const page = await browser.newPage();

    const pages: CrawlResult["pages"] = [];
    const visited = new Set<string>();
    const linkSources = new Map<string, Set<string>>();
    const forms: CrawlResult["forms"] = [];
    const accessibilityViolations: CrawlResult["accessibilityViolations"] = [];

    const queue: string[] = [normalize(baseUrl)];

    while (queue.length > 0 && pages.length < maxPages) {
      const url = queue.shift()!;
      if (visited.has(url)) continue;
      visited.add(url);

      let status: number;
      try {
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
        status = response?.status() ?? 0;
      } catch {
        status = 0; // navigation failure (timeout, connection refused, etc.)
      }
      pages.push({ url, status });

      if (status >= 200 && status < 400) {
        const links = await page
          .$$eval("a[href]", (anchors) => anchors.map((a) => (a as HTMLAnchorElement).href))
          .catch(() => [] as string[]);

        for (const rawLink of links) {
          let linkUrl: URL;
          try {
            linkUrl = new URL(rawLink);
          } catch {
            continue;
          }
          if (linkUrl.origin !== origin) continue;
          const normalized = normalize(linkUrl.toString());

          if (!linkSources.has(normalized)) linkSources.set(normalized, new Set());
          linkSources.get(normalized)!.add(url);

          if (!visited.has(normalized) && !queue.includes(normalized)) {
            queue.push(normalized);
          }
        }

        const pageForms = await page
          .$$eval("form", (formEls) =>
            formEls.map((form) => {
              const fields = Array.from(form.querySelectorAll("input, textarea, select")).map((el) => ({
                type: (el as HTMLInputElement).type ?? el.tagName.toLowerCase(),
                hasRequired: el.hasAttribute("required"),
                hasPattern: el.hasAttribute("pattern"),
              }));
              return {
                hasNoValidate: form.hasAttribute("novalidate"),
                fields,
              };
            }),
          )
          .catch(() => [] as Array<{ hasNoValidate: boolean; fields: CrawlResult["forms"][number]["fields"] }>);

        pageForms.forEach((form, index) => {
          forms.push({
            pageUrl: url,
            selector: `form:nth-of-type(${index + 1})`,
            hasNoValidate: form.hasNoValidate,
            fields: form.fields,
          });
        });

        try {
          await page.addScriptTag({ content: axeSource });
          const results = await withTimeout(
            page.evaluate(() =>
              (window as unknown as { axe: { run: (ctx: Document, opts: unknown) => Promise<{ violations: AxeViolation[] }> } }).axe.run(
                document,
                { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } },
              ),
            ),
            AXE_TIMEOUT_MS,
          );
          for (const violation of results.violations) {
            accessibilityViolations.push({
              pageUrl: url,
              ruleId: violation.id,
              impact: violation.impact ?? "minor",
              help: violation.help,
              helpUrl: violation.helpUrl,
              nodeCount: violation.nodes.length,
            });
          }
        } catch {
          // axe injection/execution failure (or timeout) on this page — skip
          // silently, matching the existing $$eval .catch(() => []) resilience
          // pattern already used for links/forms in this same loop.
        }
      }
    }

    const brokenLinks: CrawlResult["brokenLinks"] = [];
    for (const page of pages) {
      if (page.status >= 400 || page.status === 0) {
        const sources = linkSources.get(page.url);
        if (sources) {
          for (const fromUrl of sources) {
            brokenLinks.push({ fromUrl, toUrl: page.url, status: page.status });
          }
        }
      }
    }

    return { pages, brokenLinks, forms, accessibilityViolations };
  } finally {
    await browser.close();
  }
}

function normalize(url: string): string {
  const u = new URL(url);
  u.hash = "";
  return u.toString();
}
