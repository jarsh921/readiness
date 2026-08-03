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
  //
  // axe-core's axe.min.js hits the exact same gap: crawler.ts reads it via
  // createRequire(...).resolve("axe-core/axe.min.js") — a runtime-computed
  // path, not a static import — so tracing misses it too. Confirmed via a
  // real failed Vercel deploy: "Cannot find module 'axe-core/axe.min.js'".
  outputFileTracingIncludes: {
    "/api/**/*": ["../../node_modules/@sparticuz/chromium/bin/**", "../../node_modules/axe-core/axe.min.js"],
  },
};

export default nextConfig;
