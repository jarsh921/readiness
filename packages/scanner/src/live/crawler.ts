import { chromium } from "playwright-core";
import type { CrawlResult } from "@readiness/core";
import { localLaunchOptions, type ChromiumLaunch } from "./launchChromium.js";
import { axeSource } from "./axeSource.js";

const DEFAULT_MAX_PAGES = 25;
// Wall-clock ceiling on the whole crawl loop, independent of maxPages — a
// page-count cap alone doesn't bound total time once each page can itself
// take up to ~28s (15s nav + 3s hydration wait + 10s axe). Found live:
// apps/hosted's /api/scan route (maxDuration=60) hit a hard
// FUNCTION_INVOCATION_TIMEOUT on osmedicalequipcare.com — a real ~15-page
// site — the same day the networkidle wait below was added, with zero
// results returned (strictly worse than the under-reporting it fixed).
// 25s, not the more generous number this comment used to say — measured
// live in production (apps/hosted's /api/scan, maxDuration=60) against
// osmedicalequipcare.com: a 35s crawl budget produced a 54.4s total request
// (real serverless overhead — cold Chromium launch, network RTT to the
// target, the checks/serialization after this returns — adds roughly 20s
// on top of the budgeted crawl time, not the few hundred ms local testing
// suggested). That's too close to the 60s ceiling to trust under any real
// variance. 25s leaves comfortable margin for that same ~20s of overhead
// plus worst-case per-page overshoot: once a page's nav/wait/axe sequence
// has started, it isn't preemptible, so a single pathological last page
// (15s nav + up to 10s axe) can still run past the deadline by design —
// this budget bounds the *common* case, not a hard guarantee against every
// possible overshoot. The CLI/local dashboard have no such ceiling but
// gain nothing from an unbounded crawl either, so the same default applies
// everywhere rather than threading a hosted-only override through every
// caller — it does mean a large/slow site may get a partial crawl even
// when run locally.
const DEFAULT_BUDGET_MS = 25_000;
// Per-page axe-core run budget — bounds one slow/pathological page so it
// can't blow past apps/hosted's Vercel maxDuration across a full crawl.
const AXE_TIMEOUT_MS = 10_000;
// Bounds a single page that spams errors in a loop (e.g. a retry storm)
// from flooding the whole crawl's console-error collection.
const MAX_CONSOLE_ERRORS_PER_PAGE = 5;
const MAX_CONSOLE_ERROR_MESSAGE_LENGTH = 500;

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

interface RawAnchor {
  href: string;
  ariaHidden: boolean;
  rel: string;
  hiddenByStyle: boolean;
}

// Anti-bot honeypot links — invisible, aria-hidden, rel="nofollow" anchors
// some CDNs/WAFs inject into every page to bait bots that blindly follow
// every <a href> (exactly what this crawler otherwise does). A real user
// can't see or reach these, so a navigation failure on one isn't a broken
// link anyone will ever hit. Requires all three signals together — narrow
// on purpose, so a merely-nofollow or merely-hidden link (either of which
// can be legitimate on its own) still gets checked. Confirmed live against
// perseus.observer, whose Cloudflare deployment injects
// `/cdn-cgi/content?id=<single-use-nonce>` honeypot links matching this
// exact shape (aria-hidden="true" rel="nofollow noopener"
// style="display: none !important; visibility: hidden !important") on
// every page, which were false-positiving as broken links.
export function isHoneypotLink(link: RawAnchor): boolean {
  return link.ariaHidden && link.hiddenByStyle && /nofollow/i.test(link.rel);
}

/**
 * A same-origin link can still redirect off-origin — an OAuth "Connect
 * GitHub" button is exactly this: same-origin href, but the server 307s to
 * github.com's own login page. Playwright's page.goto() follows that
 * transparently, so console-error capture (see crawlSite below) needs this
 * check before attributing an event to the site being scanned, or a third
 * party's own console errors get misattributed. Confirmed live: dogfooding
 * this scanner against theslopstopper.com itself surfaced GitHub's own CSP
 * violation (from github.com/login/oauth/..., reached via
 * /api/github/connect's redirect) as if it were our bug. Returns false
 * (not same-origin) for an unparseable URL rather than throwing — an event
 * firing at an unusual moment shouldn't crash the whole crawl.
 */
export function isSameOrigin(currentPageUrl: string, scanOrigin: string): boolean {
  try {
    return new URL(currentPageUrl).origin === scanOrigin;
  } catch {
    return false;
  }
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
export async function crawlSite(
  baseUrl: string,
  opts: { maxPages?: number; budgetMs?: number; chromiumLaunch?: ChromiumLaunch } = {},
): Promise<CrawlResult> {
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
  const deadline = Date.now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  const origin = new URL(baseUrl).origin;

  const { launchOptions } = opts.chromiumLaunch ?? (await localLaunchOptions());
  const launchStart = Date.now();
  const browser = await chromium.launch(launchOptions);
  // Diagnostic only — TEMPORARY, remove once the hosted /api/scan slow-site
  // timing question (crawl budget vs. serverless overhead) is answered. See
  // apps/hosted/app/api/scan/route.ts for the matching route-level timing.
  // MUST be console.error, never console.log: this module is shared by
  // packages/mcp-server, which talks JSON-RPC over stdio — a stray
  // console.log anywhere in this call chain corrupts that protocol stream.
  // Confirmed live: a scan_readiness call with a `url` (the only path that
  // reaches crawlSite) broke the MCP server exactly this way before this
  // fix — the existing e2e test never caught it because it only exercises
  // repoPath, never url. console.error is safe: MCP only forbids stdout.
  console.error(`[crawlSite] chromium.launch() took ${Date.now() - launchStart}ms`);
  try {
    const page = await browser.newPage();

    const pages: CrawlResult["pages"] = [];
    const visited = new Set<string>();
    const linkSources = new Map<string, Set<string>>();
    const forms: CrawlResult["forms"] = [];
    const accessibilityViolations: CrawlResult["accessibilityViolations"] = [];
    const consoleErrors: CrawlResult["consoleErrors"] = [];

    // A single page is reused across every navigation in this crawl (see
    // page.goto below) — these listeners stay attached for its whole
    // lifetime, and currentUrl (updated right before each goto) is how an
    // event fired mid-page gets attributed to the right URL. Approximate by
    // nature: an error firing in the brief window around a navigation could
    // in principle be attributed to the page just left rather than the one
    // just entered, but that's a rare edge case, not a systematic bias.
    let currentUrl = "";
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      if (!isSameOrigin(page.url(), origin)) return;
      const countForPage = consoleErrors.filter((e) => e.pageUrl === currentUrl).length;
      if (countForPage >= MAX_CONSOLE_ERRORS_PER_PAGE) return;
      consoleErrors.push({ pageUrl: currentUrl, message: msg.text().slice(0, MAX_CONSOLE_ERROR_MESSAGE_LENGTH), source: "console" });
    });
    page.on("pageerror", (error) => {
      if (!isSameOrigin(page.url(), origin)) return;
      const countForPage = consoleErrors.filter((e) => e.pageUrl === currentUrl).length;
      if (countForPage >= MAX_CONSOLE_ERRORS_PER_PAGE) return;
      consoleErrors.push({ pageUrl: currentUrl, message: (error.message || String(error)).slice(0, MAX_CONSOLE_ERROR_MESSAGE_LENGTH), source: "uncaught-exception" });
    });

    const queue: string[] = [normalize(baseUrl)];
    const loopStart = Date.now();

    while (queue.length > 0 && pages.length < maxPages && Date.now() < deadline) {
      const url = queue.shift()!;
      if (visited.has(url)) continue;
      visited.add(url);

      // Found live (osmedicalequipcare.com, production): the deadline was
      // only ever checked BETWEEN pages, while every sub-operation below
      // (nav, networkidle wait, axe) always used its full fixed timeout
      // regardless of how much budget was actually left — so a page that
      // started just before the deadline could still run its full ~28s
      // worst case, and the next one after it too. Measured result: a 25s
      // budget produced a 46.7s crawl loop visiting only 3 pages. Capping
      // each sub-operation's own timeout to whatever's actually left (never
      // the full fixed constant once budget is running low) bounds the
      // overshoot to real network/rendering jitter instead of up to two
      // entire untouched fixed-timeout budgets stacked back to back.
      // Playwright treats timeout:0 as "no timeout" (wait forever), not
      // "don't wait" — treat an already-exhausted budget as an immediate
      // failure rather than passing 0 through (same gotcha as the
      // networkidle wait below).
      currentUrl = url;
      const navTimeout = Math.min(15_000, deadline - Date.now());
      // If the crawl's own budget is already gone, we never actually
      // attempt navigation at all — so there's no evidence this page is
      // broken, only that we ran out of time before checking it. Recording
      // a synthetic status:0 here used to feed straight into brokenLinks
      // below as if a real request had failed, which is misleading: found
      // live on devnotes.page, where /privacy (the last link discovered,
      // in the footer) was reported as "no response (timeout/connection
      // error)" even though it loads fine in under 50ms — every one of the
      // 14 pages ahead of it in the queue loaded fine too, the crawl's
      // fixed ~25s total budget just ran out first. Skipping the page
      // entirely (not pushed to `pages`) means it's correctly treated as
      // "not checked," not "checked and failed."
      if (navTimeout <= 0) continue;
      const navStart = Date.now();
      let status: number;
      try {
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: navTimeout });
        status = response?.status() ?? 0;
      } catch {
        status = 0; // navigation failure (timeout, connection refused, etc.)
      }
      // Diagnostic only — TEMPORARY, see the matching comment above.
      console.error(`[crawlSite] nav ${url} took ${Date.now() - navStart}ms (budget was ${navTimeout}ms), status=${status}`);
      pages.push({ url, status });

      if (status >= 200 && status < 400) {
        // Client-rendered SPAs (React/Vue/Vite, no SSR) are still mostly
        // empty at domcontentloaded — confirmed live against
        // osmedicalequipcare.com, whose real content (nav, hero, lazy/
        // animated-in sections) only finishes mounting ~2.4s after
        // domcontentloaded, growing from 34 to 43 links and roughly 4x the
        // rendered text. Without this wait, link/form extraction and the
        // axe-core accessibility scan below all run against that mostly-
        // empty shell — not a false positive but a false *negative*: real
        // issues on real content go completely unreported. Bounded and
        // non-fatal (falls through with whatever's rendered so far) so a
        // page whose network never truly idles (persistent analytics/RUM
        // beacons, websockets) doesn't get marked as a failed navigation —
        // it just doesn't get the extra wait.
        // Playwright treats timeout:0 as "no timeout" (wait forever), not
        // "don't wait" — skip the call entirely once budget is exhausted
        // rather than passing 0 through.
        const remainingBudgetMs = deadline - Date.now();
        const waitStart = Date.now();
        if (remainingBudgetMs > 0) {
          await page.waitForLoadState("networkidle", { timeout: Math.min(3_000, remainingBudgetMs) }).catch(() => {});
        }
        // Diagnostic only — TEMPORARY, see the matching comment above.
        console.error(`[crawlSite] networkidle wait for ${url} took ${Date.now() - waitStart}ms`);

        // $$eval has no built-in timeout of its own (unlike page.goto/
        // waitForLoadState) — wrapped in withTimeout, same as axe below, so
        // a page whose JS context is busy/unresponsive can't silently eat
        // the rest of the crawl's budget with no cap at all.
        const linksStart = Date.now();
        const linksTimeout = Math.min(5_000, deadline - Date.now());
        const links =
          linksTimeout > 0
            ? await withTimeout(
                page
                  .$$eval("a[href]", (anchors) =>
                    anchors.map((a) => {
                      const el = a as HTMLAnchorElement;
                      return {
                        href: el.href,
                        ariaHidden: el.getAttribute("aria-hidden") === "true",
                        rel: el.getAttribute("rel") ?? "",
                        hiddenByStyle: /display:\s*none|visibility:\s*hidden/i.test(el.getAttribute("style") ?? ""),
                      };
                    }),
                  )
                  .catch(() => [] as RawAnchor[]),
                linksTimeout,
              ).catch(() => [] as RawAnchor[])
            : [];
        // Diagnostic only — TEMPORARY, see the matching comment above.
        console.error(`[crawlSite] links $$eval for ${url} took ${Date.now() - linksStart}ms (budget was ${linksTimeout}ms)`);

        for (const raw of links) {
          if (isHoneypotLink(raw)) continue;

          let linkUrl: URL;
          try {
            linkUrl = new URL(raw.href);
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

        const formsStart = Date.now();
        const formsTimeout = Math.min(5_000, deadline - Date.now());
        const pageForms =
          formsTimeout > 0
            ? await withTimeout(
                page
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
                  .catch(() => [] as Array<{ hasNoValidate: boolean; fields: CrawlResult["forms"][number]["fields"] }>),
                formsTimeout,
              ).catch(() => [] as Array<{ hasNoValidate: boolean; fields: CrawlResult["forms"][number]["fields"] }>)
            : [];
        // Diagnostic only — TEMPORARY, see the matching comment above.
        console.error(`[crawlSite] forms $$eval for ${url} took ${Date.now() - formsStart}ms (budget was ${formsTimeout}ms)`);

        pageForms.forEach((form, index) => {
          forms.push({
            pageUrl: url,
            selector: `form:nth-of-type(${index + 1})`,
            hasNoValidate: form.hasNoValidate,
            fields: form.fields,
          });
        });

        // Same budget-capping reasoning as navTimeout above — never spend
        // the full fixed AXE_TIMEOUT_MS once the overall deadline is close.
        const axeTimeout = Math.min(AXE_TIMEOUT_MS, deadline - Date.now());
        const axeStart = Date.now();
        if (axeTimeout > 0) {
          try {
            await page.addScriptTag({ content: axeSource });
            const results = await withTimeout(
              page.evaluate(() =>
                (window as unknown as { axe: { run: (ctx: Document, opts: unknown) => Promise<{ violations: AxeViolation[] }> } }).axe.run(
                  document,
                  { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } },
                ),
              ),
              axeTimeout,
            );
            // Diagnostic only — TEMPORARY, see the matching comment above.
            console.error(`[crawlSite] axe for ${url} took ${Date.now() - axeStart}ms (budget was ${axeTimeout}ms)`);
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
            // Diagnostic only — TEMPORARY, see the matching comment above.
            console.error(`[crawlSite] axe for ${url} FAILED/TIMED OUT after ${Date.now() - axeStart}ms (budget was ${axeTimeout}ms)`);
            // axe injection/execution failure (or timeout) on this page —
            // skip silently, matching the existing $$eval .catch(() => [])
            // resilience pattern already used for links/forms in this loop.
          }
        }
      }
    }

    // Diagnostic only — TEMPORARY, see the matching comment above.
    console.error(`[crawlSite] crawl loop took ${Date.now() - loopStart}ms, visited ${pages.length} page(s)`);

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

    return { pages, brokenLinks, forms, accessibilityViolations, consoleErrors };
  } finally {
    await browser.close();
  }
}

function normalize(url: string): string {
  const u = new URL(url);
  u.hash = "";
  return u.toString();
}
