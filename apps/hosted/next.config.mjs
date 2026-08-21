import { withSentryConfig } from "@sentry/nextjs";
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
  // extra allowances beyond Sentry's own ingest host below.
  //
  // connect-src needs an explicit allowance for Sentry's ingest domain — it
  // otherwise falls back to default-src 'self', which would silently block
  // the browser SDK's own error-reporting requests even with a real DSN
  // configured. Org-specific (the host segment of the DSN, not per-project),
  // so this one line covers every project under this Sentry org.
  //
  // 'unsafe-eval' is added ONLY outside production: `next dev`'s webpack
  // HMR wraps every module in an eval() call for fast refresh, which the
  // strict policy silently blocks. Found live — this didn't just print a
  // console warning, it broke React state updates in dev entirely (a form
  // input's own onChange stopped propagating, so a submit button that
  // should enable once valid input exists stayed stuck disabled). A real
  // `next build` doesn't use eval-based bundling, so production stays on
  // the strict policy — confirmed by testing an actual production build
  // (next build + next start), not just dev, before trusting either one.
  async headers() {
    const scriptSrc = process.env.NODE_ENV === "production" ? "'self' 'unsafe-inline'" : "'self' 'unsafe-inline' 'unsafe-eval'";
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Content-Security-Policy",
            // img-src needs an explicit allowance for GitHub's avatar CDN —
            // the showcase PR card (components/landing/ShowcasePr.tsx) renders
            // the real stopslop-scanner bot's avatar straight from
            // avatars.githubusercontent.com, which the default 'self' data:
            // policy was silently blocking (found live: a blank box in place
            // of the avatar, only on browsers that actually enforce CSP for
            // <img> — some didn't, which is why this wasn't caught earlier).
            value: `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self' https://o4511782494535680.ingest.us.sentry.io;`,
          },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig);
