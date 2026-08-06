import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { isMatch } from "micromatch";
import type { RepoReader } from "@readiness/core";
import { createLocalRepoReader } from "@readiness/scanner";
import { buildRepoSummary } from "./repoSummary.js";

const FIXTURES = join(import.meta.dirname, "../../../fixtures");

/** In-memory RepoReader for cases a real fixture directory would be overkill for — same glob engine (micromatch) the real repo readers use, so pattern-matching behavior is trustworthy, not a hand-rolled stand-in. */
function fakeRepoReader(files: Record<string, string>): RepoReader {
  return {
    async readFile(path: string) {
      return files[path];
    },
    async glob(pattern: string | string[]) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern];
      return Object.keys(files).filter((f) => isMatch(f, patterns));
    },
  };
}

describe("buildRepoSummary", () => {
  // File-listing order is a deterministic alphabetical sort (glob's own
  // traversal order isn't guaranteed stable across runs/platforms) — these
  // snapshots reflect that sort, not raw glob order.
  it("includes real page.tsx content for the route-file branch (not just a bare path list)", async () => {
    const summary = await buildRepoSummary(createLocalRepoReader(join(FIXTURES, "sample-app")));
    expect(summary).toBe(
      "App name: sample-app\n\nRoute files (5):\n  app/about/page.tsx\n  app/api/contact/route.ts\n  app/api/public-data/route.ts\n  app/contact/page.tsx\n  app/page.tsx\n\nKey file contents (ground flow planning in what's actually there, not assumed boilerplate):\n\n--- app/page.tsx ---\nimport Link from \"next/link\";\nimport ClientWidget from \"../components/ClientWidget\";\n\nexport default function HomePage() {\n  return (\n    <main>\n      <h1>Sample App</h1>\n      <nav>\n        <Link href=\"/about\">About</Link>\n        <Link href=\"/contact\">Contact</Link>\n        <Link href=\"/this-page-does-not-exist\">Broken link (seeded)</Link>\n      </nav>\n      <ClientWidget />\n    </main>\n  );\n}\n\n\n--- app/about/page.tsx ---\nexport default function AboutPage() {\n  return (\n    <main>\n      <h1>About</h1>\n      <p>This is a minimal fixture app used to verify the readiness scanner end to end.</p>\n      {/* Seeded issue: no alt attribute — should trip accessibility.axe-violations via axe-core's image-alt rule. */}\n      <img src=\"/team-photo.png\" width={200} height={150} />\n    </main>\n  );\n}\n",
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

  it("finds nested route files when the zip root is a monorepo, not the app itself", async () => {
    // Shaped like someone zipping the whole monorepo instead of just
    // apps/web — root-relative ROUTE_GLOBS ("app/**/page.tsx") match
    // nothing here, since the real app is a level down.
    const reader = fakeRepoReader({
      "package.json": JSON.stringify({ name: "my-monorepo" }),
      "packages/shared/index.ts": "export const x = 1;",
      "apps/web/app/page.tsx": "export default function Home() { return <main>Home</main>; }",
      "apps/web/app/about/page.tsx": "export default function About() { return <main>About</main>; }",
    });

    const summary = await buildRepoSummary(reader);
    expect(summary).toContain("Route files (nested under a subdirectory — likely a monorepo)");
    expect(summary).toContain("apps/web/app/about/page.tsx");
    expect(summary).toContain("apps/web/app/page.tsx");
    // The real page content should be included, not just its path — this is
    // exactly the grounding that was missing before, which let flow planning
    // hallucinate a UI structure that doesn't exist.
    expect(summary).toContain("--- apps/web/app/page.tsx ---");
    expect(summary).toContain("export default function Home()");
  });

  it("prefers root-relative route files over nested ones when both exist (a real single-app repo shouldn't get the monorepo fallback)", async () => {
    const reader = fakeRepoReader({
      "app/page.tsx": "export default function Home() { return <main>Home</main>; }",
      // A red herring that happens to look monorepo-shaped nested under an
      // unrelated directory (e.g. a vendored example) — should be ignored
      // once the root-relative glob already found real matches.
      "examples/demo/app/page.tsx": "export default function Demo() { return <main>Demo</main>; }",
    });

    const summary = await buildRepoSummary(reader);
    expect(summary).toContain("Route files (1)");
    expect(summary).not.toContain("nested under a subdirectory");
    expect(summary).not.toContain("examples/demo/app/page.tsx");
  });
});
