import { describe, expect, it, vi } from "vitest";
import { createOriginGuardHandler, type OriginGuardState } from "./originGuard.js";

const ALLOWED_ORIGIN = "http://127.0.0.1:39100";

function fakeRoute(opts: { url: string; isNavigation: boolean; isMainFrame: boolean }) {
  const frame = { parentFrame: () => (opts.isMainFrame ? null : {}) };
  const request = {
    isNavigationRequest: () => opts.isNavigation,
    frame: () => frame,
    url: () => opts.url,
  };
  const route = {
    request: () => request,
    continue: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
  return route;
}

describe("createOriginGuardHandler", () => {
  it("allows a same-origin main-frame navigation", async () => {
    const state: OriginGuardState = { blocked: false };
    const handler = createOriginGuardHandler(ALLOWED_ORIGIN, state);
    const route = fakeRoute({ url: `${ALLOWED_ORIGIN}/dashboard`, isNavigation: true, isMainFrame: true });

    await handler(route as never);

    expect(route.continue).toHaveBeenCalledOnce();
    expect(route.abort).not.toHaveBeenCalled();
    expect(state.blocked).toBe(false);
  });

  it("blocks a cross-origin main-frame navigation and records it", async () => {
    const state: OriginGuardState = { blocked: false };
    const handler = createOriginGuardHandler(ALLOWED_ORIGIN, state);
    const route = fakeRoute({ url: "https://evil.example.com/steal", isNavigation: true, isMainFrame: true });

    await handler(route as never);

    expect(route.abort).toHaveBeenCalledOnce();
    expect(route.continue).not.toHaveBeenCalled();
    expect(state.blocked).toBe(true);
    expect(state.blockedUrl).toBe("https://evil.example.com/steal");
  });

  it("passes through non-navigation requests without checking origin (e.g. same-app XHR/asset fetches)", async () => {
    const state: OriginGuardState = { blocked: false };
    const handler = createOriginGuardHandler(ALLOWED_ORIGIN, state);
    const route = fakeRoute({ url: "https://cdn.example.com/font.woff2", isNavigation: false, isMainFrame: true });

    await handler(route as never);

    expect(route.continue).toHaveBeenCalledOnce();
    expect(state.blocked).toBe(false);
  });

  it("does not block a cross-origin navigation inside a non-main frame", async () => {
    const state: OriginGuardState = { blocked: false };
    const handler = createOriginGuardHandler(ALLOWED_ORIGIN, state);
    const route = fakeRoute({ url: "https://embedded.example.com/widget", isNavigation: true, isMainFrame: false });

    await handler(route as never);

    expect(route.continue).toHaveBeenCalledOnce();
    expect(state.blocked).toBe(false);
  });

  // Regression test: found live against a real app. Playwright's
  // request.frame() can throw for the very first navigation of a freshly
  // created page ("Frame for this navigation request is not available") —
  // this crashed the whole CLI process and left an orphaned server behind,
  // because the throw happens inside Playwright's own event dispatch, not
  // this process's normal await chain.
  it("treats a cross-origin navigation as main-frame (and blocks it) when request.frame() throws", async () => {
    const state: OriginGuardState = { blocked: false };
    const handler = createOriginGuardHandler(ALLOWED_ORIGIN, state);
    const request = {
      isNavigationRequest: () => true,
      frame: () => {
        throw new Error("Frame for this navigation request is not available, because the request was issued before the frame is created.");
      },
      url: () => "https://evil.example.com/steal",
    };
    const route = { request: () => request, continue: vi.fn(async () => {}), abort: vi.fn(async () => {}) };

    await handler(route as never);

    expect(route.abort).toHaveBeenCalledOnce();
    expect(route.continue).not.toHaveBeenCalled();
    expect(state.blocked).toBe(true);
  });

  it("never lets an unexpected error escape the handler unhandled", async () => {
    const state: OriginGuardState = { blocked: false };
    const handler = createOriginGuardHandler(ALLOWED_ORIGIN, state);
    const request = {
      isNavigationRequest: () => {
        throw new Error("something Playwright-internal went wrong");
      },
    };
    const route = { request: () => request, continue: vi.fn(async () => {}), abort: vi.fn(async () => {}) };

    await expect(handler(route as never)).resolves.toBeUndefined();
    expect(route.abort).toHaveBeenCalledOnce();
  });
});
