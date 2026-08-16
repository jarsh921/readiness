import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { scanReadiness, scanReadinessInputSchema } from "./tools/scanReadiness.js";
import { applyFixes, applyFixesInputSchema } from "./tools/applyFixes.js";
import { agentTestFlows, agentTestFlowsInputSchema } from "./tools/agentTestFlows.js";

const server = new McpServer({ name: "slopstopper", version: "0.1.0" });

server.registerTool(
  "scan_readiness",
  {
    description:
      "Scans a local repo and/or a live URL for production-readiness gaps (security, reliability, observability, functional). " +
      "Read-only — never writes files or takes any mutating action. Returns a prioritized punch list and a readiness score.",
    inputSchema: scanReadinessInputSchema.shape,
  },
  scanReadiness,
);

server.registerTool(
  "apply_fixes",
  {
    description:
      "Applies automated fixes to files in the target repo. When dryRun is false, this WRITES to disk. " +
      "Always defaults to a dry-run preview.",
    inputSchema: applyFixesInputSchema.shape,
  },
  applyFixes,
);

server.registerTool(
  "agent_test_flows",
  {
    description:
      "Runs real browser-driven functional tests against a locally-started copy of the app — the agent plans a few " +
      "realistic user flows and clicks through them. Costs real Anthropic API spend (bounded by costCeilingUsd, " +
      "default $1.00) and typically takes 1-3+ minutes. Requires ANTHROPIC_API_KEY in this MCP server's environment. " +
      "Never takes mutating actions against a user-supplied URL — only against a local server this tool starts itself.",
    inputSchema: agentTestFlowsInputSchema.shape,
  },
  agentTestFlows,
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr only — writing to stdout on a stdio server corrupts the JSON-RPC stream.
  console.error("slopstopper MCP server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
