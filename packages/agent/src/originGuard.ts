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
    const request = route.request();
    if (!request.isNavigationRequest()) {
      await route.continue();
      return;
    }

    const frame = request.frame();
    if (frame.parentFrame() !== null) {
      // Not the main frame (e.g. a same-app iframe) — out of scope for this guard.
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
  };
}

export async function installOriginGuard(context: BrowserContext, allowedOrigin: string): Promise<OriginGuardState> {
  const state: OriginGuardState = { blocked: false };
  await context.route("**/*", createOriginGuardHandler(allowedOrigin, state));
  return state;
}
