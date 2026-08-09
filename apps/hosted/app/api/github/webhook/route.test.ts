import { createHmac } from "node:crypto";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import type { Finding } from "@readiness/core";

const mintInstallationTokenMock = vi.fn();
const readRepoFromGitHubMock = vi.fn();
const runScanMock = vi.fn();
const postCheckRunMock = vi.fn();

vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    mintInstallationToken: mintInstallationTokenMock,
    readRepoFromGitHub: readRepoFromGitHubMock,
    runScan: runScanMock,
    postCheckRun: postCheckRunMock,
  };
});

const getPreviousScanMock = vi.fn();
const recordScanMock = vi.fn();
vi.mock("../../../lib/scans.js", () => ({
  getPreviousScan: getPreviousScanMock,
  recordScan: recordScanMock,
}));

const SECRET = "test-webhook-secret-do-not-use-in-production";

beforeAll(() => {
  process.env.GITHUB_WEBHOOK_SECRET = SECRET;
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = "fake-key-not-used-since-mintInstallationToken-is-mocked";
});

const { POST } = await import("./route.js");

function sign(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
}

function webhookRequest(event: string, payload: unknown): Request {
  const raw = JSON.stringify(payload);
  return new Request("https://example.com/api/github/webhook", {
    method: "POST",
    headers: { "x-github-event": event, "x-hub-signature-256": sign(raw) },
    body: raw,
  });
}

function finding(title: string, severity: number): Finding {
  return {
    id: `${title}:1`,
    checkId: "reliability.n-plus-one-query",
    domain: "reliability",
    title,
    detail: "x",
    severity: severity as Finding["severity"],
    confidence: 1,
    applicability: 1,
    remediationTier: "yellow",
    remediation: { summary: "x", fixAvailable: false },
  };
}

const REPO = { name: "widgets", default_branch: "main", owner: { login: "acme" } };

describe("POST /api/github/webhook", () => {
  beforeEach(() => {
    mintInstallationTokenMock.mockReset().mockResolvedValue({ token: "ghs_test", expiresAt: "later" });
    readRepoFromGitHubMock.mockReset().mockResolvedValue({ repo: {}, warnings: [] });
    runScanMock.mockReset();
    postCheckRunMock.mockReset().mockResolvedValue({ checkRunUrl: "https://github.com/acme/widgets/runs/1" });
    getPreviousScanMock.mockReset().mockResolvedValue(undefined);
    recordScanMock.mockReset().mockResolvedValue(undefined);
  });

  it("rejects a request with an invalid signature", async () => {
    const raw = JSON.stringify({ action: "opened" });
    const request = new Request("https://example.com/api/github/webhook", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": "sha256=not-real" },
      body: raw,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    expect(response.status).toBe(400);
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("no-ops on a pull_request action that isn't opened/synchronize/reopened", async () => {
    const request = webhookRequest("pull_request", {
      action: "closed",
      repository: REPO,
      pull_request: { head: { sha: "sha1" } },
      installation: { id: 1 },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();
    expect(data.skipped).toContain("closed");
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("no-ops on a push to a non-default branch", async () => {
    const request = webhookRequest("push", { ref: "refs/heads/feature-x", after: "sha1", repository: REPO, installation: { id: 1 } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();
    expect(data.skipped).toContain("non-default branch");
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("no-ops on an event type that isn't pull_request or push", async () => {
    const request = webhookRequest("issues", { action: "opened" });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();
    expect(data.skipped).toContain("issues");
    expect(mintInstallationTokenMock).not.toHaveBeenCalled();
  });

  it("scans a pull_request opened event and posts a neutral check run", async () => {
    runScanMock.mockResolvedValue({ findings: [finding("N+1 query", 6)], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });

    const request = webhookRequest("pull_request", {
      action: "opened",
      repository: REPO,
      pull_request: { head: { sha: "pr-sha" } },
      installation: { id: 42 },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(request as any);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(mintInstallationTokenMock).toHaveBeenCalledWith(expect.objectContaining({ installationId: 42 }));
    expect(readRepoFromGitHubMock).toHaveBeenCalledWith("ghs_test", "acme", "widgets", "pr-sha");

    expect(postCheckRunMock).toHaveBeenCalledTimes(1);
    const checkRunArgs = postCheckRunMock.mock.calls[0][0];
    expect(checkRunArgs.headSha).toBe("pr-sha");
    expect(checkRunArgs.title).toMatch(/^Readiness: \d+%$/);
    expect(checkRunArgs.summary).toContain("First scan for this repo.");

    expect(recordScanMock).toHaveBeenCalledWith("acme", "widgets", "pr-sha", expect.any(Number), expect.objectContaining({ total: 1 }));
  });

  it("includes a delta against the previous scan when one exists", async () => {
    runScanMock.mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
    getPreviousScanMock.mockResolvedValue({
      id: 1,
      owner: "acme",
      repo: "widgets",
      commitSha: "old-sha",
      readinessScore: 70,
      findingsSummary: { counts: { red: 0, yellow: 1, green: 0 }, total: 1, topFindings: [] },
      createdAt: new Date(),
    });

    const request = webhookRequest("push", { ref: "refs/heads/main", after: "new-sha", repository: REPO, installation: { id: 1 } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(request as any);

    const checkRunArgs = postCheckRunMock.mock.calls[0][0];
    // 0 findings now vs 1 before -> a clean scan should score 100, a real
    // improvement over the previous 70 — asserting the delta text reflects
    // real movement, not just that a delta exists.
    expect(checkRunArgs.summary).toMatch(/\+\d+ since last scan/);
  });
});
