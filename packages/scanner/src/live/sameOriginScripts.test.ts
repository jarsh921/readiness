import { describe, it, expect } from "vitest";
import { extractSameOriginScriptSrcs, fetchSameOriginScripts } from "./sameOriginScripts.js";
import type { FetchedPage } from "./fetchPage.js";

function fakePage(body: string): FetchedPage {
  return { status: 200, headers: new Headers(), body };
}

describe("extractSameOriginScriptSrcs", () => {
  it("extracts a path-relative script src", () => {
    expect(extractSameOriginScriptSrcs('<script src="/a.js"></script>', "https://example.com")).toEqual(["/a.js"]);
  });

  it("resolves and keeps a same-origin absolute script src", () => {
    expect(extractSameOriginScriptSrcs('<script src="https://example.com/a.js"></script>', "https://example.com")).toEqual(["/a.js"]);
  });

  it("drops a cross-origin script src", () => {
    expect(extractSameOriginScriptSrcs('<script src="https://cdn.other.test/a.js"></script>', "https://example.com")).toEqual([]);
  });

  it("keeps the query string, so a cache-busted URL isn't mistaken for a different, wrong path", () => {
    expect(extractSameOriginScriptSrcs('<script src="/a.js?v=123"></script>', "https://example.com")).toEqual(["/a.js?v=123"]);
  });

  it("resolves a protocol-relative same-origin script src", () => {
    expect(extractSameOriginScriptSrcs('<script src="//example.com/a.js"></script>', "https://example.com")).toEqual(["/a.js"]);
  });

  it("caps the number of results at max", () => {
    const html = Array.from({ length: 10 }, (_, i) => `<script src="/chunk-${i}.js"></script>`).join("");
    expect(extractSameOriginScriptSrcs(html, "https://example.com", 3)).toHaveLength(3);
  });

});

describe("fetchSameOriginScripts", () => {
  it("fetches each same-origin script and pairs it with its body", async () => {
    const html = '<script src="/a.js"></script><script src="/b.js"></script>';
    const bodies: Record<string, string> = { "/a.js": "content-a", "/b.js": "content-b" };
    const results = await fetchSameOriginScripts(html, "https://example.com", async (path) => fakePage(bodies[path] ?? ""));
    expect(results).toEqual([
      { src: "/a.js", body: "content-a" },
      { src: "/b.js", body: "content-b" },
    ]);
  });

  it("skips a script that still fails after a retry, without aborting the rest", async () => {
    const html = '<script src="/broken.js"></script><script src="/ok.js"></script>';
    const results = await fetchSameOriginScripts(html, "https://example.com", async (path) => {
      if (path === "/broken.js") throw new Error("network error");
      return fakePage("ok-content");
    });
    expect(results).toEqual([{ src: "/ok.js", body: "ok-content" }]);
  });

  it("retries once and recovers from a single transient failure — regression: found live against theslopstopper.com, a transient fetch failure on the one chunk containing the Sentry signature intermittently (~1 in 5 scans) made a real Sentry setup read as 'no error monitoring'", async () => {
    let attempts = 0;
    const results = await fetchSameOriginScripts('<script src="/flaky.js"></script>', "https://example.com", async () => {
      attempts++;
      if (attempts === 1) throw new Error("transient network error");
      return fakePage("recovered-content");
    });
    expect(results).toEqual([{ src: "/flaky.js", body: "recovered-content" }]);
    expect(attempts).toBe(2);
  });
});
