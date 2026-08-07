import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // playwright-core needs real Node (native browser process spawn), and
  // @sparticuz/chromium ships a Linux-only compressed binary blob that must
  // never get pulled into the webpack/edge bundle — keep both external, same
  // pattern apps/web already uses for the (heavier) plain `playwright` package.
  serverExternalPackages: ["playwright-core", "@sparticuz/chromium"],
  // D:\Repos has other projects' lockfiles as siblings of this repo — pin
  // the tracing root explicitly so Next.js doesn't guess wrong.
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  // @sparticuz/chromium's .br binary blobs are loaded via a runtime-computed
  // fs path (not a statically-analyzable require), which output file tracing
  // can miss on its own — force-include them for the scan route explicitly.
  // Confirmed via a real failed Vercel deploy + Next.js's own docs: in a
  // monorepo, outputFileTracingIncludes paths always resolve relative to
  // THIS file's directory (apps/hosted), never outputFileTracingRoot — and
  // since npm workspaces hoists this package to the monorepo root's
  // node_modules (confirmed locally: apps/hosted/node_modules has no
  // @sparticuz/chromium of its own), the path must reach up two levels.
  outputFileTracingIncludes: {
    "/api/**/*": ["../../node_modules/@sparticuz/chromium/bin/**"],
  },
  // Same headers our own security.missing-headers check recommends and
  // --fix would scaffold — verified first that this app loads no external
  // fonts/scripts/CDN resources, so a same-origin-only CSP doesn't need any
  // extra allowances.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
