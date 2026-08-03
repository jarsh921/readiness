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
  // Unverified against a real Vercel deploy yet; that's exactly what Phase 1
  // deployment (next task) is for.
  outputFileTracingIncludes: {
    "/api/**/*": ["./node_modules/@sparticuz/chromium/bin/**"],
  },
};

export default nextConfig;
