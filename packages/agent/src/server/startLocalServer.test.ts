import { describe, expect, it } from "vitest";
import net from "node:net";
import { findFreePort } from "./startLocalServer.js";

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
