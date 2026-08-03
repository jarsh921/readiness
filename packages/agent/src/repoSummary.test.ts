import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { createLocalRepoReader } from "@readiness/scanner";
import { buildRepoSummary } from "./repoSummary.js";

const FIXTURES = join(import.meta.dirname, "../../../fixtures");

describe("buildRepoSummary", () => {
  // Snapshots captured from the pre-refactor, repoRoot-string-based
  // buildRepoSummary against these exact fixtures — proves the RepoReader-
  // based rewrite produces byte-identical output, not just "looks similar."
  // File-listing order was later changed to a deterministic alphabetical
  // sort (glob's own traversal order isn't guaranteed stable across
  // runs/platforms) — these snapshots reflect that sort, not raw glob order.
  it("matches the pre-refactor snapshot for a Next.js app (route-file branch)", async () => {
    const summary = await buildRepoSummary(createLocalRepoReader(join(FIXTURES, "sample-app")));
    expect(summary).toBe(
      "App name: sample-app\n\nRoute files (5):\n  app/about/page.tsx\n  app/api/contact/route.ts\n  app/api/public-data/route.ts\n  app/contact/page.tsx\n  app/page.tsx",
    );
  });

  it("matches the pre-refactor snapshot for a Python app (Python-fallback branch)", async () => {
    const summary = await buildRepoSummary(createLocalRepoReader(join(FIXTURES, "sample-python")));
    expect(summary).toBe("App name: (unknown)\n\nSource files (2):\n  app.py\n  service.py");
  });

  it("matches the pre-refactor snapshot for a Vite app (generic-JS-fallback + entrypoint-excerpt branch)", async () => {
    const summary = await buildRepoSummary(createLocalRepoReader(join(FIXTURES, "sample-vite")));
    expect(summary).toBe(
      'App name: sample-vite\n\nSource files (3):\n  src/App.tsx\n  src/main.tsx\n  vite.config.ts\n\nKey file contents (ground flow planning in what\'s actually there, not assumed boilerplate):\n\n--- src/App.tsx ---\nimport { useState } from "react";\n\nexport default function App() {\n  const [email, setEmail] = useState("");\n  const [subscribed, setSubscribed] = useState(false);\n\n  // Seeded issue: defined but never wired up — the button below has its\n  // own inline no-op handler instead of calling this. Clicking it does\n  // nothing: no error, no visible change, no network call. Exactly the\n  // kind of "looks fine, does nothing" bug a static scan can\'t catch but\n  // a real click can.\n  function handleSubscribe() {\n    setSubscribed(true);\n  }\n  void handleSubscribe;\n\n  return (\n    <main style={{ fontFamily: "sans-serif", maxWidth: 480, margin: "4rem auto", padding: "0 1rem" }}>\n      <h1>Sample Vite App</h1>\n      <p>A minimal fixture for exercising the generalized Node/Vite path of --agent-test.</p>\n\n      <section style={{ marginTop: "2rem" }}>\n        <h2>Newsletter signup</h2>\n        <input\n          type="email"\n          placeholder="you@example.com"\n          value={email}\n          onChange={(e) => setEmail(e.target.value)}\n          style={{ padding: "0.5rem", marginRight: "0.5rem" }}\n        />\n        <button onClick={() => {}}>Subscribe</button>\n        {subscribed && <p>Thanks for subscribing!</p>}\n      </section>\n    </main>\n  );\n}\n',
    );
  });
});
