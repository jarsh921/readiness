import type { Check, CheckInput, Finding } from "@readiness/core";

const COMPRESSED_ENCODINGS = ["gzip", "br", "deflate", "zstd"];

export const missingCompressionCheck: Check = {
  id: "functional.missing-compression",
  domain: "functional",
  title: "Response compression not enabled",
  description: "Checks whether the homepage response is served with gzip/brotli compression.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const home = await input.live.fetchPage("/");
    // A tiny response may legitimately be served uncompressed (compression
    // overhead can exceed the savings below ~1-2KB) — most hosts already
    // skip compressing those, so don't flag a response this small either.
    const MIN_BODY_LENGTH_TO_EXPECT_COMPRESSION = 1024;
    if (home.body.length < MIN_BODY_LENGTH_TO_EXPECT_COMPRESSION) return [];

    const encoding = home.headers.get("content-encoding")?.toLowerCase();
    if (encoding && COMPRESSED_ENCODINGS.includes(encoding)) return [];

    return [
      {
        id: "functional.missing-compression:/",
        checkId: "functional.missing-compression",
        domain: "functional",
        title: "Response compression not enabled",
        detail: `The homepage response (${home.body.length} bytes) was served without gzip/brotli compression (no matching Content-Encoding header). Most hosts/CDNs enable this by default — its absence usually means it was explicitly turned off somewhere in front of the app.`,
        severity: 3,
        confidence: 0.6,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Enable gzip or brotli compression on the server/CDN in front of the app.",
          fixAvailable: false,
          guidance: "Most hosts (Vercel, Cloudflare, nginx with gzip module) compress responses automatically — check whether it's been disabled in your server/CDN config.",
        },
        locator: { url: input.live.baseUrl },
      },
    ];
  },
};
