# readiness

A production-readiness diagnostic for apps built fast (often with AI help). Point it at a repo and/or a live URL — it scans for the security, reliability, and observability gaps that don't show up until something breaks in production, and gives you a prioritized punch list instead of a wall of noise.

Available as a CLI, a local web dashboard, and an MCP server. All three wrap the same scan engine, so results are identical either way.

## Why

AI coding tools make it easy to ship an app fast and easy to miss the things nobody thinks to ask for: security headers, dependency CVEs, timeout handling, error monitoring, RLS policies. This tool exists to catch that gap — not by replacing judgment, but by surfacing what's actually missing, ranked by how much it matters relative to how easy it is to fix.

## Quickstart

```bash
npm install
npx playwright install chromium   # one-time, needed for URL scans
npm run build
```

**CLI:**

```bash
node packages/cli/dist/index.js --repo /path/to/your/app --yes
```

Add `--url https://your-app.example.com` for live checks (security headers, CORS, exposed secrets in shipped JS, broken links, form validation) alongside the repo checks. `--format json` for machine-readable output. `--fix` applies the safe auto-fixable findings — add `--dry-run` to preview without writing anything.

Add `--agent-test` to have an LLM actually click through a few real user flows (see [Agent-driven flow testing](#agent-driven-flow-testing) below) — requires `--repo` and `ANTHROPIC_API_KEY`.

**Web UI** (same scan engine, a form instead of flags):

```bash
npm run dev -w apps/web
```

Open `http://localhost:3000`. Local only — no auth, no hosting, same trust model as the CLI (it scans repos you point it at, on your machine).

**MCP server** (for Claude Desktop, Cursor, or any MCP-compatible AI tool): published as [`slopstopper-mcp`](https://www.npmjs.com/package/slopstopper-mcp) on npm — see [`packages/mcp-server/README.md`](packages/mcp-server/README.md) for the `npx`-based config snippet. No local build needed to use it; `npm run build -w packages/mcp-server` is only for developing this repo itself.

Exposes `scan_readiness` (read-only), `apply_fixes` (writes files when `dryRun: false`), and `agent_test_flows` (real browser actions + API spend, gated behind `ANTHROPIC_API_KEY`) as three separate tools, so a host shows each one's risk profile distinctly rather than burying it behind a flag.

## What it checks

Ten checks across four domains — Security, Reliability, Observability, Functional — each producing findings tagged by remediation tier:

- 🟢 **auto-fix** — the tool can apply this directly (`--fix`)
- 🟡 **guided** — the tool tells you exactly what to do; you do it
- 🔴 **decision** — the tool explains why it matters and recommends something, but you have to choose

Findings are ranked by **risk-reduction-per-effort**, not raw severity — a cheap, high-confidence fix outranks a nominally more severe but low-confidence, high-effort one. That's deliberate: the goal is maximizing how many things actually get fixed, not producing the most alarming-looking list.

## Agent-driven flow testing

Everything above is static analysis — code and config at rest. `--agent-test` (CLI) or the "Agent-test real user flows" checkbox (web UI) adds something the static checks structurally can't: an LLM plans a handful of realistic user flows for the app, then actually drives a headless browser through them step by step, judging pass/fail. It catches things like a form that silently 404s on submit — a real bug no static check can see, because nothing about the code itself is wrong.

**Requirements:** `--repo` (no URL-only agent testing) and `ANTHROPIC_API_KEY` set in the environment. If either is missing it prints a message and the rest of the scan runs normally — it never hard-fails the scan.

**Supported app types**, each requiring dependencies already installed (no install step — too slow and too risky to run unattended):

- **npm apps** — Next.js, Vite, or anything with a `start`, `preview` (Vite's production-serve convention), or `dev` script, with `node_modules` present (checked in the target directory and its ancestors, so npm/yarn/pnpm workspace-hoisted installs work too).
- **Python/FastAPI apps** — detected via `requirements*.txt` + a `main.py` containing `FastAPI(...)` (root or one level down), started via `uvicorn` from an existing local venv (`.venv`/`venv`/`env`). Flask and Django aren't supported yet.

**The safety boundary is non-negotiable:** the agent only ever takes real, mutating actions (clicks, form fills, submits) against a local server this tool starts and controls itself — built and started from the target repo on an ephemeral port it verified was free first. It **never** acts against a user-supplied `--url`. This is enforced at the network layer: a Playwright route interceptor hard-blocks any main-frame navigation request that would leave the local server's own origin, before the request can fire. A flow that legitimately needs to leave the origin (OAuth, a payment redirect) comes back `inconclusive`, not `failed` — same as hitting the per-flow step cap or the pass's dollar cost ceiling. Only a flow the model explicitly judges as broken becomes a finding; `inconclusive` never does. Same treatment for a flow that turns out to target a JSON API endpoint with no HTML to click through at all (detected via response content-type) — that's a category mismatch, not a bug.

Findings from this pass show up in the `functional` domain alongside everything else, ranked the same way.

## Ecosystem support

| Ecosystem | Dependency CVEs | Framework-specific checks |
|---|---|---|
| Node.js / npm | ✅ (via lockfile) | Next.js error boundary, security headers |
| Python / pip | ✅ (`requirements*.txt`, exact pins only) | — |
| Java / Maven | ✅ (partial — see below) | Spring missing-exception-handler |

Everything else (Go, Ruby, Rust, PHP, .NET, browser extensions) is detected and labeled but not scanned — if you point `--repo` at one of these, or if a sibling directory in your repo uses one, the tool says so explicitly rather than staying silent about the gap.

**Maven coverage is inherently partial.** Dependencies managed by a parent POM or an imported BOM (common with `spring-boot-starter-parent`) aren't visible without running Maven itself, which this tool deliberately doesn't shell out to. When this happens, a "Maven dependency scan has partial coverage" finding tells you how many of the declared dependencies were actually checked.

## Known limitations

- **Heuristic checks are heuristics.** `external-call-no-timeout`, `missing-rls`, and `missing-exception-handler-java` are pattern-based, not full static analysis — they're confidence-scored accordingly and worth a manual look before acting.
- **`--fix` is narrow by design.** It only ever applies safe, mechanical changes (security headers, an error boundary, a `.env.example` scaffold, a Sentry config scaffold). It never rewrites application logic or removes a hardcoded secret from source — those stay guided, not automated.
- **The intake questions default conservatively.** Running with `--yes` (CLI) skips the ~5 context questions (does this handle payments, is it public, etc.) in favor of defaults that bias toward flagging more, not less.
- **No multi-project orchestration yet.** One `--repo` target per scan. A monorepo with a JS frontend and a Python backend needs two runs — the tool will tell you the other one exists, but won't scan it automatically.
- **`--agent-test` supports npm apps (Next.js, Vite) and Python/FastAPI**, costs real API spend (small — a handful of Opus 5 + Haiku 4.5 calls, capped by a per-pass dollar ceiling), and judges pass/fail with an LLM rather than deterministic assertions — treat its findings as a strong signal worth a manual look, not ground truth. Flask and Django aren't supported yet.
- **`--agent-test` doesn't work well on multi-tenant, hostname-routed apps.** It always serves the local build on bare `127.0.0.1:<port>`; an app whose middleware resolves the requested page by hostname (e.g. per-tenant custom domains) won't recognize that as a connected domain and will show its own fallback for every route. Found live dogfooding against exactly this shape of app — every flow "failed" identically because the app itself, correctly, showed a "domain not connected" page.
- **`--agent-test` needs an app with a browsable HTML UI.** A pure JSON API backend (a FastAPI service with no HTML templates, for example) has nothing to click through — the tool detects this deterministically (via response content-type) and reports `inconclusive`, not a false "bug," but there's genuinely nothing useful for it to test there. Point it at the frontend that consumes the API instead.
- **Vite apps need to honor `PORT` and bind `127.0.0.1` explicitly.** Unlike Next.js, Vite doesn't read a `PORT` env var by default and its dev/preview server binds IPv6 loopback (`::1`) only — add `server: { port: Number(process.env.PORT), host: "127.0.0.1" }` (and the same under `preview`) to `vite.config.ts`, or `--agent-test` won't be able to reach it. See `fixtures/sample-vite/vite.config.ts` for a working example.

## Project structure

npm workspaces monorepo:

```
apps/web/          # Next.js dashboard — wraps the scanner via a Node-runtime API route
packages/core/      # shared types (Finding, Check, ScanResult, ...)
packages/scanner/    # the actual scan engine — checks, repo/manifest parsers, fixes
packages/scoring/    # ranking + readiness score
packages/agent/      # --agent-test: LLM flow planning + browser automation
packages/mcp-server/ # MCP server exposing the scan engine as tools
packages/cli/        # CLI entrypoint
fixtures/           # seeded test fixtures (sample-app, sample-vite, sample-python, sample-maven)
```

## Development

```bash
npm run build     # tsc -b across all packages
npm test          # vitest — parser/scoring unit tests
```

Real-world verification for new checks: seed the relevant fixture under `fixtures/`, then run the CLI against it and against a real repo you have on hand — the fixtures alone won't catch everything (several bugs in this codebase were only found by testing against real code, not synthetic fixtures).

