import { describe, expect, it } from "vitest";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findFreePort, hasNodeModulesAvailable } from "./startLocalServer.js";

// Regression test for the port-collision bug from earlier dogfooding: a
// stray already-running server on our chosen port must never be mistaken
// for the app we're about to start.
describe("findFreePort", () => {
  it("skips a port that is already occupied by another process", async () => {
    const occupied = await new Promise<net.Server>((resolve) => {
      const server = net.createServer();
      server.listen(39_100, "127.0.0.1", () => resolve(server));
    });

    try {
      const port = await findFreePort();
      expect(port).not.toBe(39_100);

      // the returned port must actually be free/bindable, not just "not 39100"
      await new Promise<void>((resolve, reject) => {
        const probe = net.createServer();
        probe.once("error", reject);
        probe.once("listening", () => probe.close(() => resolve()));
        probe.listen(port, "127.0.0.1");
      });
    } finally {
      await new Promise<void>((resolve) => occupied.close(() => resolve()));
    }
  });
});

// Regression test found while dogfooding: fixtures/sample-app is an npm
// workspace member with dependencies hoisted to the monorepo root, not
// installed locally — the naive "does repoRoot/node_modules exist" check
// wrongly rejected it as uninstalled.
describe("hasNodeModulesAvailable", () => {
  it("finds node_modules that lives in an ancestor directory (workspace hoisting)", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "agent-workspace-"));
    try {
      await fs.mkdir(path.join(root, "node_modules"));
      const member = path.join(root, "packages", "member-app");
      await fs.mkdir(member, { recursive: true });

      expect(await hasNodeModulesAvailable(member)).toBe(true);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("returns false when no node_modules exists locally or in any ancestor", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "agent-uninstalled-"));
    try {
      expect(await hasNodeModulesAvailable(root)).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
