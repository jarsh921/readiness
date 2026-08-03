import type { BrowserContext, Route } from "playwright";

export interface OriginGuardState {
  blocked: boolean;
  blockedUrl?: string;
}

/**
 * The hard safety boundary for the whole agent layer: no request that would
 * navigate the main frame off the local server's own origin is ever allowed
 * through. Enforced at the network layer (context.route), registered before
 * any navigation happens — checking page.url() after the fact is too late,
 * since a mutating request could already have fired by then.
 *
 * Exported separately from the wiring below so it can be unit-tested with a
 * hand-built fake Route/Request, no real browser required.
 */
export function createOriginGuardHandler(allowedOrigin: string, state: OriginGuardState) {
  return async (route: Route): Promise<void> => {
    try {
      const request = route.request();
      if (!request.isNavigationRequest()) {
        await route.continue();
        return;
      }

      // request.frame() can throw ("Frame for this navigation request is
      // not available") for the very first navigation of a freshly created
      // page — found live, it crashed the whole process because this
      // handler runs inside Playwright's own event dispatch, outside the
      // normal await chain, so an uncaught throw here doesn't surface as a
      // rejected promise this process can catch — it's fatal. When we can't
      // tell, default to treating it as main-frame so the origin check
      // still applies; the failure mode of a false positive here is one
      // inconclusive flow, not a bypassed safety boundary.
      let isMainFrame: boolean;
      try {
        isMainFrame = request.frame().parentFrame() === null;
      } catch {
        isMainFrame = true;
      }
      if (!isMainFrame) {
        await route.continue();
        return;
      }

      let requestOrigin: string;
      try {
        requestOrigin = new URL(request.url()).origin;
      } catch {
        await route.abort();
        return;
      }

      if (requestOrigin !== allowedOrigin) {
        state.blocked = true;
        state.blockedUrl = request.url();
        await route.abort();
        return;
      }

      await route.continue();
    } catch {
      // Defense in depth: never let anything unexpected escape this handler
      // unhandled — abort is the safe default (costs one inconclusive flow;
      // letting a request through unverified would defeat the guard).
      try {
        await route.abort();
      } catch {
        // route may already be resolved by this point; nothing more to do
      }
    }
  };
}

export async function installOriginGuard(context: BrowserContext, allowedOrigin: string): Promise<OriginGuardState> {
  const state: OriginGuardState = { blocked: false };
  await context.route("**/*", createOriginGuardHandler(allowedOrigin, state));
  return state;
}
