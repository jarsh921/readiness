import { neon } from "@neondatabase/serverless";

// One serverless HTTP-based client, lazily constructed — @neondatabase/serverless's
// neon() opens no persistent connection (it's a fetch-based driver, not a
// pool), so there's no lifecycle to manage across route invocations the way
// a traditional pg Pool would need.
let cached: ReturnType<typeof neon> | undefined;

export function sql(): ReturnType<typeof neon> {
  if (!cached) {
    const url = process.env.POSTGRES_URL;
    if (!url) throw new Error("POSTGRES_URL is not set");
    cached = neon(url);
  }
  return cached;
}
