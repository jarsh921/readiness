import { describe, it, expect } from "vitest";
import { isHoneypotLink } from "./crawler.js";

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
