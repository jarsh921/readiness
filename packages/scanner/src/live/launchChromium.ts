import type { LaunchOptions } from "playwright-core";

export interface ChromiumLaunch {
  launchOptions: LaunchOptions;
}

/**
 * CLI / mcp-server / the local dashboard — points at a normally installed
 * Playwright browser (`npx playwright install chromium`), same as this
 * project has always used locally. Async for a uniform call site with
 * serverlessLaunchOptions(), even though nothing here actually awaits.
 */
export async function localLaunchOptions(): Promise<ChromiumLaunch> {
  return { launchOptions: { headless: true } };
}

/**
 * For a hosted deployment (Vercel or similar). @sparticuz/chromium ships a
 * Linux-only Chromium build sized for serverless function limits — it's
 * explicitly documented as not working on macOS/Windows, so this is a
 * dynamic import: local CLI usage on any platform must never load this
 * module at all, only a real serverless (Linux) deployment calls this
 * function in the first place.
 *
 * Deliberately matches @sparticuz/chromium's own documented Playwright
 * example exactly — no custom --user-data-dir. An earlier version of this
 * function added one defensively (to avoid /tmp filling up on a warm
 * instance), but that was never verified against a real deploy: Playwright's
 * plain launch() (not launchPersistentContext) rejects a manually-passed
 * --user-data-dir outright and already manages its own ephemeral profile
 * directory per launch, cleaned up on browser.close() — confirmed by a real
 * "browserType.launch: Pass userDataDir parameter to
 * launchPersistentContext(...) instead" error on an actual Vercel deploy.
 */
export async function serverlessLaunchOptions(): Promise<ChromiumLaunch> {
  const { default: chromium } = await import("@sparticuz/chromium");

  return {
    launchOptions: {
      headless: true,
      executablePath: await chromium.executablePath(),
      args: chromium.args,
    },
  };
}
