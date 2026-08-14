import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { parseShowcasePrBody, fetchShowcasePr, toPublicShowcasePr, SHOWCASE_OWNER, SHOWCASE_REPO, type ShowcasePr } from "./showcasePr";

const REAL_PR_BODY = [
  "Opened automatically by [SlopStopper](https://github.com/apps/stopslop-scanner) after a scan.",
  "",
  "Addresses:",
  "- security.missing-headers",
  "- security.dependency-cves (next@14.2.5)",
  "- accessibility.axe-violations",
  "",
  "Files changed: `app/error.tsx`, `package.json`, `app/page.tsx`",
  "",
  "---",
  "",
  "**AI-generated fixes (2) — review carefully, these were written by an LLM, not a template:**",
  "- `package.json` — Upgrade next to a patched version.",
  "- `app/page.tsx` — Fix \"Images must have alternative text\" — see axe-core's own guidance for this rule.",
  "---",
  "",
  "<details>",
  "<summary><strong>Full scan results — 51% readiness, 22 findings</strong></summary>",
  "",
  "✅ fixed in this PR · ⬜ still outstanding",
  "",
  "**Security**",
  "- ✅ 🔴 Missing recommended security headers",
  "- ⬜ 🔴 CORS reflects arbitrary origin with credentials allowed — needs a decision",
  "",
  "**Reliability**",
  "- ⬜ 🟡 Possible N+1 database query — guided fix — [want this fixed too?](https://theslopstopper.com/#pricing)",
  "",
  "</details>",
  "",
  "📊 [View the full report](https://theslopstopper.com/report/jarsh921/slopstopper-demo)",
].join("\n");

describe("parseShowcasePrBody", () => {
  it("parses a real fix-PR body into its structured sections", () => {
    const result = parseShowcasePrBody(REAL_PR_BODY);

    expect(result).toEqual({
      addresses: ["security.missing-headers", "security.dependency-cves (next@14.2.5)", "accessibility.axe-violations"],
      filesChanged: ["app/error.tsx", "package.json", "app/page.tsx"],
      aiFixes: [
        { files: "package.json", summary: "Upgrade next to a patched version." },
        { files: "app/page.tsx", summary: "Fix \"Images must have alternative text\" — see axe-core's own guidance for this rule." },
      ],
      readinessScore: 51,
      findingCount: 22,
      reportUrl: "https://theslopstopper.com/report/jarsh921/slopstopper-demo",
      lockfileWarning: undefined,
      findingsSections: [
        {
          domain: "Security",
          items: [
            { resolved: true, severityEmoji: "🔴", title: "Missing recommended security headers", detail: undefined, nudge: undefined },
            { resolved: false, severityEmoji: "🔴", title: "CORS reflects arbitrary origin with credentials allowed", detail: "needs a decision", nudge: undefined },
          ],
        },
        {
          domain: "Reliability",
          items: [
            {
              resolved: false,
              severityEmoji: "🟡",
              title: "Possible N+1 database query",
              detail: "guided fix",
              nudge: { text: "want this fixed too?", url: "https://theslopstopper.com/#pricing" },
            },
          ],
        },
      ],
    });
  });

  it("returns an empty findingsSections array (not a throw) when the <details> block is missing or empty", () => {
    const body = [
      "Addresses:",
      "- security.missing-headers",
      "",
      "Full scan results — 40% readiness, 3 findings",
      "",
      "📊 [View the full report](https://theslopstopper.com/report/acme/widgets)",
    ].join("\n");

    expect(parseShowcasePrBody(body)?.findingsSections).toEqual([]);
  });

  it("returns an empty aiFixes array for a PR with only deterministic auto-fixes", () => {
    const body = [
      "Opened automatically by [SlopStopper](https://github.com/apps/stopslop-scanner) after a scan.",
      "",
      "Addresses:",
      "- security.missing-headers",
      "",
      "Files changed: `next.config.js`",
      "",
      "---",
      "",
      "<details>",
      "<summary><strong>Full scan results — 70% readiness, 5 findings</strong></summary>",
      "",
      "</details>",
      "",
      "📊 [View the full report](https://theslopstopper.com/report/acme/widgets)",
    ].join("\n");

    const result = parseShowcasePrBody(body);

    expect(result?.aiFixes).toEqual([]);
    expect(result?.readinessScore).toBe(70);
  });

  it("picks up a lockfile-regeneration warning when present", () => {
    const body =
      REAL_PR_BODY.split("Files changed: `app/error.tsx`, `package.json`, `app/page.tsx`\n").join(
        "Files changed: `app/error.tsx`, `package.json`, `app/page.tsx`\n\n⚠️ package.json changed but package-lock.json couldn't be regenerated automatically — run `npm install` locally and push the updated lockfile before merging, or CI/the preview deploy will fail on the mismatch.\n",
      );

    const result = parseShowcasePrBody(body);

    expect(result?.lockfileWarning).toContain("couldn't be regenerated automatically");
  });

  it("returns undefined for a body with no Addresses: section", () => {
    expect(parseShowcasePrBody("Some unrelated PR description with no structure at all.")).toBeUndefined();
  });

  it("returns undefined when the readiness-score / report-link footer is missing", () => {
    const body = ["Addresses:", "- security.missing-headers", "", "Files changed: `next.config.js`"].join("\n");

    expect(parseShowcasePrBody(body)).toBeUndefined();
  });
});

describe("fetchShowcasePr", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("fetches the most recent stopslop-scanner[bot] PR from the hardcoded showcase repo and parses it", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          number: 9,
          title: "SlopStopper: apply 1 auto-fix",
          body: null,
          html_url: "https://github.com/x/y/pull/9",
          created_at: "2026-08-13T00:00:00Z",
          user: { login: "someone-else", avatar_url: "https://example.com/other.png" },
        },
        {
          number: 7,
          title: "SlopStopper: apply 6 auto-fixes and 6 AI fixes",
          body: REAL_PR_BODY,
          html_url: "https://github.com/jarsh921/slopstopper-demo/pull/7",
          created_at: "2026-08-14T01:00:00Z",
          user: { login: "stopslop-scanner[bot]", avatar_url: "https://avatars.githubusercontent.com/in/12345" },
        },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchShowcasePr();

    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.github.com/repos/${SHOWCASE_OWNER}/${SHOWCASE_REPO}/pulls?state=all&sort=created&direction=desc&per_page=10`,
      expect.anything(),
    );
    expect(result?.prNumber).toBe(7);
    expect(result?.title).toBe("SlopStopper: apply 6 auto-fixes and 6 AI fixes");
    expect(result?.readinessScore).toBe(51);
    expect(result?.avatarUrl).toBe("https://avatars.githubusercontent.com/in/12345");
    expect(result?.createdAt).toBe("2026-08-14T01:00:00Z");
  });

  it("returns undefined (not a throw) when the GitHub request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => ({}) }),
    );

    await expect(fetchShowcasePr()).resolves.toBeUndefined();
  });

  it("returns undefined when fetch itself throws (network error)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("network down")),
    );

    await expect(fetchShowcasePr()).resolves.toBeUndefined();
  });

  it("returns undefined when no PR by the bot is found", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [{ number: 1, title: "unrelated", body: "x", html_url: "https://github.com/x/y/pull/1", user: { login: "a-human" } }],
      }),
    );

    await expect(fetchShowcasePr()).resolves.toBeUndefined();
  });
});

describe("toPublicShowcasePr", () => {
  it("strips owner, prUrl, and reportUrl — the fields that carry the demo repo owner's real GitHub username", () => {
    const pr: ShowcasePr = {
      owner: SHOWCASE_OWNER,
      repo: SHOWCASE_REPO,
      prNumber: 7,
      prUrl: `https://github.com/${SHOWCASE_OWNER}/${SHOWCASE_REPO}/pull/7`,
      title: "SlopStopper: apply 1 auto-fix",
      avatarUrl: "https://avatars.githubusercontent.com/in/12345",
      createdAt: "2026-08-14T00:00:00Z",
      addresses: ["security.missing-headers"],
      filesChanged: ["next.config.js"],
      aiFixes: [],
      readinessScore: 70,
      findingCount: 5,
      reportUrl: `https://theslopstopper.com/report/${SHOWCASE_OWNER}/${SHOWCASE_REPO}`,
      findingsSections: [],
    };

    const result = toPublicShowcasePr(pr);

    expect(result).not.toHaveProperty("owner");
    expect(result).not.toHaveProperty("prUrl");
    expect(result).not.toHaveProperty("reportUrl");
    expect(JSON.stringify(result)).not.toContain(SHOWCASE_OWNER);
    // Everything the UI actually renders survives untouched.
    expect(result.repo).toBe(SHOWCASE_REPO);
    expect(result.prNumber).toBe(7);
    expect(result.title).toBe("SlopStopper: apply 1 auto-fix");
    expect(result.readinessScore).toBe(70);
  });
});
