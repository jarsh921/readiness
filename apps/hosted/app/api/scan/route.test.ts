import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { GITHUB_INSTALL_COOKIE_NAME, serializeGithubInstall } from "../../lib/githubInstallCookie.js";

const runScanMock = vi.fn();
const readRepoFromZipMock = vi.fn();
const readRepoFromGitHubMock = vi.fn();
const mintInstallationTokenMock = vi.fn();
vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    runScan: runScanMock,
    readRepoFromZip: readRepoFromZipMock,
    readRepoFromGitHub: readRepoFromGitHubMock,
    mintInstallationToken: mintInstallationTokenMock,
    checkUrlIsSafeToCrawl: vi.fn(),
  };
});

const getDismissedFindingIdsMock = vi.fn();
vi.mock("../../lib/dismissedFindings.js", () => ({ getDismissedFindingIds: getDismissedFindingIdsMock }));

beforeAll(() => {
  process.env.COOKIE_SIGNING_SECRET = "test-cookie-signing-secret-do-not-use-in-production";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = "fake-key-not-used-since-mintInstallationToken-is-mocked";
});

const { POST } = await import("./route.js");

function scanRequest(fields: Record<string, string | Blob>, withInstallCookie = false): NextRequest {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  const headers: Record<string, string> = {};
  if (withInstallCookie) {
    const cookie = serializeGithubInstall({ installationId: 42, verifiedAt: Date.now() });
    headers.cookie = `${GITHUB_INSTALL_COOKIE_NAME}=${cookie}`;
  }
  return new NextRequest("https://example.com/api/scan", { method: "POST", body, headers });
}

describe("POST /api/scan", () => {
  it("rejects a request with no url, file, or githubRepo", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(scanRequest({}) as any);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("Provide a URL");
  });

  it("rejects a request that includes both an uploaded file and a githubRepo, rather than silently preferring one", async () => {
    const zip = new File([new Uint8Array([1, 2, 3])], "project.zip");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await POST(scanRequest({ file: zip, githubRepo: "acme/widgets" }) as any);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("not both");
  });

  describe("dismissedFindingIds (GitHub-repo scans)", () => {
    beforeEach(() => {
      runScanMock.mockReset().mockResolvedValue({ findings: [], skipped: [], intake: {}, passiveSignals: {}, uncoveredProjects: [] });
      readRepoFromZipMock.mockReset().mockResolvedValue({ repo: {}, warnings: [] });
      readRepoFromGitHubMock.mockReset().mockResolvedValue({ repo: {}, warnings: [] });
      mintInstallationTokenMock.mockReset().mockResolvedValue({ token: "ghs_test", expiresAt: "later" });
      getDismissedFindingIdsMock.mockReset().mockResolvedValue(new Set(["security.x:1", "security.y:2"]));
    });

    it("seeds the response's dismissedFindingIds from the server's own record for a GitHub-repo scan", async () => {
      const response = await POST(scanRequest({ githubRepo: "acme/widgets" }, true));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(getDismissedFindingIdsMock).toHaveBeenCalledWith("acme", "widgets");
      expect(data.dismissedFindingIds.sort()).toEqual(["security.x:1", "security.y:2"]);
    });

    it("never looks up dismissals for a zip-based scan — no durable owner/repo identity to key it by", async () => {
      const zip = new File([new Uint8Array([1, 2, 3])], "project.zip");
      const response = await POST(scanRequest({ file: zip }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(getDismissedFindingIdsMock).not.toHaveBeenCalled();
      expect(data.dismissedFindingIds).toEqual([]);
    });
  });
});
