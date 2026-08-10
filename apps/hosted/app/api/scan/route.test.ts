import { describe, it, expect, vi } from "vitest";

vi.mock("@readiness/scanner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@readiness/scanner")>();
  return {
    ...actual,
    runScan: vi.fn(),
    readRepoFromZip: vi.fn(),
    readRepoFromGitHub: vi.fn(),
    mintInstallationToken: vi.fn(),
    checkUrlIsSafeToCrawl: vi.fn(),
  };
});

const { POST } = await import("./route.js");

function scanRequest(fields: Record<string, string | Blob>): Request {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new Request("https://example.com/api/scan", { method: "POST", body: body as any });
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
});
