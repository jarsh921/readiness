import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.resolve(__dirname, "../dist/index.js");
const SAMPLE_APP = path.resolve(__dirname, "../../../fixtures/sample-app");

interface RawCallResult {
  lines: string[];
  toolResultText: string;
  isError: boolean;
}

/**
 * Real end-to-end verification: spawns the actual built server as a
 * subprocess and speaks raw newline-delimited JSON-RPC over its stdin/stdout
 * — the same wire format any MCP host (Claude Desktop, Cursor, ...) uses.
 * This is deliberately hand-rolled rather than going through
 * @modelcontextprotocol/client's own transport, because that transport owns
 * the child process internally and doesn't expose its raw stdout stream —
 * reading stdout directly here is what lets this test assert every single
 * line the process ever writes parses as JSON, which is the actual
 * regression test for the "never write to stdout" constraint (a stray
 * console.log anywhere in the scanner/scoring/agent dependency chain would
 * show up as a non-JSON line and fail this immediately, not just "eventually
 * hang" the way a well-behaved client might mask it).
 */
function callToolOverStdio(toolName: string, args: Record<string, unknown>, timeoutMs = 60_000): Promise<RawCallResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [SERVER_ENTRY], { stdio: ["pipe", "pipe", "pipe"] });
    let buffer = "";
    const lines: string[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      finish(() => reject(new Error(`Timed out waiting for a result from ${toolName}`)));
    }, timeoutMs);

    function finish(fn: () => void): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      fn();
    }

    function send(msg: Record<string, unknown>): void {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    }

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;

        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          finish(() =>
            reject(
              new Error(
                `Non-JSON-RPC content appeared on stdout — this is exactly what the "never write to stdout" ` +
                  `constraint guards against. Raw line: ${JSON.stringify(line)}`,
              ),
            ),
          );
          return;
        }
        lines.push(line);

        const msg = parsed as { id?: number; result?: { content?: Array<{ text?: string }>; isError?: boolean } };
        if (msg.id === 1) {
          // Initialize handshake complete — finish it, then call the tool.
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: toolName, arguments: args } });
        } else if (msg.id === 2) {
          const text = msg.result?.content?.[0]?.text ?? "";
          finish(() => resolve({ lines, toolResultText: text, isError: Boolean(msg.result?.isError) }));
        }
      }
    });

    child.on("error", (err) => finish(() => reject(err)));

    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "readiness-e2e-test-client", version: "0.0.1" },
      },
    });
  });
}

/**
 * A trivial local static server, not a real-network external site — scan_readiness
 * with a `url` target is a legitimate localhost scan (see crawlSite.ts's own
 * docstring: the SSRF guard is the hosted app's job, not this shared function's),
 * so this avoids both external-network flakiness in CI and depending on any
 * site this repo doesn't control staying up/unchanged.
 */
function startStaticServer(html: string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

describe("readiness MCP server (e2e, real subprocess over stdio)", () => {
  it("scan_readiness returns a well-formed report and never corrupts stdout", async () => {
    const result = await callToolOverStdio("scan_readiness", { repoPath: SAMPLE_APP });

    expect(result.isError).toBe(false);
    expect(result.toolResultText).toContain("Readiness score:");
    expect(result.toolResultText).toContain("Findings:");
    expect(result.lines.length).toBeGreaterThan(0);
  }, 60_000);

  it("scan_readiness with a url target never corrupts stdout — regression for crawlSite.ts's diagnostic logging using console.log instead of console.error, found live: a url-based scan broke the stdio JSON-RPC stream because it's the only path that reaches the Playwright crawl, which the repoPath-only tests above never exercise", async () => {
    const { url, close } = await startStaticServer("<html><body><h1>Hello from a local test page</h1></body></html>");
    try {
      const result = await callToolOverStdio("scan_readiness", { url });

      expect(result.isError).toBe(false);
      expect(result.toolResultText).toContain("Readiness score:");
      expect(result.lines.length).toBeGreaterThan(0);
    } finally {
      await close();
    }
  }, 60_000);

  it("scan_readiness reports a clear error when neither repoPath nor url is given", async () => {
    const result = await callToolOverStdio("scan_readiness", {});

    expect(result.isError).toBe(true);
    expect(result.toolResultText).toContain("Provide at least one of repoPath or url");
  }, 30_000);

  it("apply_fixes writes real files to a disposable copy of the fixture, never the checked-in original", async () => {
    // Copy source only — skip .next, which is large build output unrelated
    // to what apply_fixes touches and would just slow the copy down.
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "readiness-mcp-apply-fixes-"));
    try {
      await fs.cp(SAMPLE_APP, tempDir, {
        recursive: true,
        filter: (src) => !src.split(path.sep).includes(".next"),
      });

      // fixtures/sample-app already has its error boundary (and security
      // headers) applied from earlier --fix dogfooding in this repo's
      // history, so a repo-only scan of it as-is has no remaining
      // auto-fixable findings (missing-headers itself only fires against a
      // live URL, not a bare repo scan, so touching next.config.js here
      // wouldn't have mattered anyway). Delete app/error.tsx in THIS
      // DISPOSABLE COPY ONLY to recreate a real "before fix" repo-only
      // finding — never touches the checked-in fixture.
      await fs.rm(path.join(tempDir, "app", "error.tsx"));

      const result = await callToolOverStdio("apply_fixes", { repoPath: tempDir, dryRun: false });

      expect(result.isError).toBe(false);
      expect(result.toolResultText).toContain("Applied fixes:");
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }, 60_000);
});
