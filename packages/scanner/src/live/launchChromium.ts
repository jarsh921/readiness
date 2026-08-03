import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LaunchOptions } from "playwright-core";

export interface ChromiumLaunch {
  launchOptions: LaunchOptions;
  /** call after browser.close() — only the serverless launch needs this */
  cleanup?: () => Promise<void>;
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
 * Gives each invocation its own --user-data-dir and cleans it up
 * afterward: on a warm (reused) serverless instance, Playwright doesn't
 * clean this up itself, and /tmp fills up over repeated invocations until
 * it throws ERR_INSUFFICIENT_RESOURCES — a documented gotcha in
 * @sparticuz/chromium's own README, not something discovered the hard way
 * here.
 */
export async function serverlessLaunchOptions(): Promise<ChromiumLaunch> {
  const { default: chromium } = await import("@sparticuz/chromium");
  const userDataDir = path.join(os.tmpdir(), `pw-${randomUUID()}`);

  return {
    launchOptions: {
      headless: true,
      executablePath: await chromium.executablePath(),
      args: [...chromium.args, `--user-data-dir=${userDataDir}`],
    },
    cleanup: async () => {
      await fs.rm(userDataDir, { recursive: true, force: true });
    },
  };
}
