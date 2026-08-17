import { describe, it, expect } from "vitest";
import { isHoneypotLink, isSameOrigin } from "./crawler.js";

describe("isHoneypotLink", () => {
  it("flags a Cloudflare-style honeypot link — regression for a real false positive found live against perseus.observer", () => {
    expect(
      isHoneypotLink({
        href: "https://perseus.observer/cdn-cgi/content?id=abc123",
        ariaHidden: true,
        rel: "nofollow noopener",
        hiddenByStyle: true,
      }),
    ).toBe(true);
  });

  it("does not flag a normal visible link", () => {
    expect(
      isHoneypotLink({
        href: "https://example.com/about",
        ariaHidden: false,
        rel: "",
        hiddenByStyle: false,
      }),
    ).toBe(false);
  });

  it("does not flag a merely rel=nofollow link that's still visible (e.g. an outbound affiliate link)", () => {
    expect(
      isHoneypotLink({
        href: "https://example.com/partner",
        ariaHidden: false,
        rel: "nofollow",
        hiddenByStyle: false,
      }),
    ).toBe(false);
  });

  it("does not flag a merely visually-hidden link with no nofollow (e.g. a legitimate skip-link target)", () => {
    expect(
      isHoneypotLink({
        href: "https://example.com/skip-to-content",
        ariaHidden: true,
        rel: "",
        hiddenByStyle: true,
      }),
    ).toBe(false);
  });
});

describe("isSameOrigin", () => {
  it("returns true when the current page is still on the scan's own origin", () => {
    expect(isSameOrigin("https://example.com/about", "https://example.com")).toBe(true);
  });

  it("returns false after a same-origin link redirected off-origin — regression for a real false positive found live: dogfooding this scanner against theslopstopper.com, an OAuth 'Connect GitHub' button (a same-origin href) 307-redirected to github.com's own login page, whose console errors were misattributed to the site being scanned", () => {
    expect(isSameOrigin("https://github.com/login/oauth/authorize?client_id=x", "https://theslopstopper.com")).toBe(false);
  });

  it("treats a different subdomain as a different origin", () => {
    expect(isSameOrigin("https://www.example.com/", "https://example.com")).toBe(false);
  });

  it("returns false for an unparseable URL rather than throwing", () => {
    expect(isSameOrigin("not a url", "https://example.com")).toBe(false);
  });
});
