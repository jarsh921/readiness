# @readiness/mcp-server

Wraps the same scan engine the CLI and web dashboard use (`@readiness/scanner`, `@readiness/scoring`, `@readiness/agent`) as an MCP (Model Context Protocol) server, so an MCP-compatible AI tool — Claude Desktop, Cursor, etc. — can scan a repo for production-readiness gaps directly, without a separate CLI install.

Local only, stdio transport — same trust model as the CLI: it scans repos you (or the AI tool acting on your behalf) point it at, on your machine.

## Build

```bash
npm run build
```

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
    "readiness": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/packages/mcp-server/dist/index.js"],
      "env": {
        "ANTHROPIC_API_KEY": "sk-ant-..."
      }
    }
  }
}
```

The `env.ANTHROPIC_API_KEY` entry is only needed if you want `agent_test_flows` available — omit it and that tool will return a clear error instead of running. Restart Claude Desktop after editing the config.
