# slopstopper-mcp

Wraps the same scan engine the CLI and web dashboard use as an MCP (Model Context Protocol) server, so an MCP-compatible AI tool — Claude Desktop, Cursor, etc. — can scan a repo for production-readiness gaps directly, without a separate install.

Local only, stdio transport — same trust model as the CLI: it scans repos you (or the AI tool acting on your behalf) point it at, on your machine. Published as a single self-contained bundle (esbuild) with no dependency on any unpublished internal package.

## Browser setup (one-time)

Live-URL scanning (`scan_readiness` with a `url`) and `agent_test_flows` both drive a real headless browser via Playwright. `npm`/`npx` alone don't download the browser binary — install it once:

```bash
npx playwright install chromium
```

A repo-only scan (`scan_readiness` with just `repoPath`) doesn't need this.

## Tools

| Tool | Side effects | Requirements |
|---|---|---|
| `scan_readiness` | Read-only | `repoPath` and/or `url` |
| `apply_fixes` | Writes files to disk when `dryRun: false` (default `true`) | `repoPath` |
| `agent_test_flows` | Real browser actions against a **local server this tool starts itself** (never a user-supplied URL); costs real Anthropic API spend, bounded by `costCeilingUsd` (default $1.00); typically 1-3+ minutes | `repoPath`, `ANTHROPIC_API_KEY` set in this server's own environment |

## Wiring into Claude Desktop

Add to `claude_desktop_config.json` (macOS/Linux: `~/Library/Application Support/Claude/claude_desktop_config.json`; Windows: `%AppData%\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "slopstopper": {
      "command": "npx",
      "args": ["-y", "slopstopper-mcp"],
      "env": {
        "ANTHROPIC_API_KEY": "sk-ant-..."
      }
    }
  }
}
```

The `env.ANTHROPIC_API_KEY` entry is only needed if you want `agent_test_flows` available — omit it and that tool will return a clear error instead of running. Restart Claude Desktop after editing the config.

Cursor and other MCP-compatible tools use the same `command`/`args`/`env` shape in their own config file.

## Building from source (contributing to this repo, not needed to just use the tool)

```bash
npm run build
```

Bundles `src/index.ts` into a single `dist/index.js` via esbuild — the internal scan-engine packages (`@readiness/core`, `scanner`, `scoring`, `agent` — this repo's own workspace packages, not separately installable) get inlined; `playwright`, `playwright-core`, `@sparticuz/chromium`, and `@modelcontextprotocol/server` stay external (native/binary or genuinely-shared-SDK dependencies that can't or shouldn't be bundled).
