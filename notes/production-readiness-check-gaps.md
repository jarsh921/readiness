# Production-readiness check gaps — research (2026-08-16)

Research into what other checks fit the tool's core question — "as a first pass, is my app production ready?" — beyond the current 23 checks.

## Current coverage (23 checks, 5 domains)

- **Security (12)**: headers, HSTS/HTTPS-redirect, TLS expiry, DNSSEC, SPF/DMARC/CAA, CORS, secrets, CSRF, rate-limiting, RLS/access-rules, dependency CVEs
- **Reliability (5)**: CI pipeline, error boundary, external-call timeouts, N+1 queries/pooling, Java exception handling
- **Observability (1)**: error monitoring
- **Functional (5)**: broken links, form validation, test coverage, discovery files, coverage-correlation
- **Accessibility (1)**: axe-core (broad WCAG coverage already)

**Notable structural gap:** there's no "performance" dimension at all — nothing about page speed, bundle size, or Core Web Vitals.

## Tier A — cheap, high-value, fits existing infra (build first)

| Check | What it catches | Why it's cheap |
|---|---|---|
| Console errors during crawl | JS errors that silently break the page on load | Crawler already renders every page in real Chromium — just add a `page.on('console')`/`pageerror` listener, same pattern as the existing accessibility scan |
| Cookie security flags | Session cookies missing `Secure`/`HttpOnly`/`SameSite` | Live header check, same shape as `missing-headers` |
| Custom 404/500 pages | Visitors hitting a blank/framework-default error page | Request one deliberately-bad path, check response isn't a generic stack trace or blank page |
| Compression enabled | Uncompressed responses (slower load, wastes bandwidth) | `Content-Encoding` header check, same shape as `missing-headers` |
| In-memory session store in prod | App breaks the moment you run 2 instances (classic silent scaling bug) | Repo grep for `express-session` w/ default `MemoryStore`, Flask default sessions — same pattern as existing rate-limit/CSRF checks |
| Global uncaught-exception/unhandled-rejection handler (Node) | One bad promise rejection crashes the whole process | Mirrors `errorBoundary.ts`'s logic, just for the backend process instead of the React tree |

## Tier B — good fit, moderate effort

- **Health-check endpoint** (`/health`, `/healthz`) — presence-only, signals orchestration-readiness
- **DB migration tooling detected** (Prisma migrate / Alembic / Flyway / a migrations folder) — signals schema changes are tracked, not ad hoc
- **Subresource Integrity (SRI)** missing on third-party `<script>` tags — crawler already has the page HTML, so this is inspecting what you already loaded
- **Mixed content** (HTTP resource loaded on an HTTPS page) — same, cheap once inspecting loaded resources
- **WHOIS/domain registration expiry** — useful signal, but RDAP data quality is inconsistent across TLDs; needs testing against real domains before committing

## Tier C — real gap, bigger lift, needs a deliberate decision

**Performance / Core Web Vitals** (LCP, CLS, bundle size, image optimization). Legitimate blind spot — a slow site failing under real load is a classic prod-readiness failure. But it requires a new `Domain` value (touches `DOMAIN_ORDER` in two UI files — same blast-radius tradeoff deliberately avoided for "seo" earlier) and either Lighthouse or Chrome DevTools Protocol timing wired into the crawler. Not an "easy batch" item — worth its own go/no-go conversation.

## Not recommended (unchanged reasoning from earlier sessions)

- **DKIM** — no fixed record name; selector is provider-specific and unguessable without a list, high false-negative rate
- **Dangling subdomain / subdomain takeover** — needs subdomain enumeration (no full list available passively), high false-negative rate
- **SQLi/XSS pattern-matching in code** — too false-positive-prone for a first-pass tool without real taint analysis
- **Payment / Privacy checks** — too fuzzy/legally risky to claim
- **Pentest / active DAST** — breaks the tool's deliberately passive-only philosophy (no side-effect-causing requests against third-party sites)

## Status

- Tier A: in progress (started 2026-08-16)
- Tier B: not started
- Tier C: not started, needs a scoping conversation before starting
