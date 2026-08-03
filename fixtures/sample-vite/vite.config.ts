import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Two things --agent-test needs that Vite doesn't do by default:
// 1. It doesn't read a PORT env var the way Next.js does — --agent-test sets
//    PORT to whatever free port it picked, so this config has to honor it
//    explicitly for both `vite` (dev) and `vite preview`.
// 2. Its default host binds IPv6 loopback (::1) only. --agent-test's health
//    check targets 127.0.0.1 explicitly (IPv4) — found live: without this,
//    the server starts and serves fine, but the health check never sees it.
const port = process.env.PORT ? Number(process.env.PORT) : undefined;

export default defineConfig({
  plugins: [react()],
  server: { port, host: "127.0.0.1", strictPort: true },
  preview: { port, host: "127.0.0.1", strictPort: true },
});
