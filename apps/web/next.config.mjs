import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The scanner package uses Playwright (native browser binaries) and
  // Node-only APIs (fs, XML parsing) — never let this get bundled for the
  // edge runtime or client, it only ever runs inside the API route.
  serverExternalPackages: ["playwright"],
  // D:\Repos has other projects' lockfiles as siblings of this repo (the
  // same cross-repo contamination the scanner itself guards against) —
  // pin the tracing root explicitly so Next.js doesn't guess wrong.
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
};

export default nextConfig;
