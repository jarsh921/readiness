import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchShowcasePrMock = vi.fn();
// toPublicShowcasePr is real logic worth exercising for real (see
// showcasePr.test.ts's own dedicated test), not something to stub out here —
// this file mocks fetchShowcasePr's network call only.
vi.mock("../../lib/showcasePr.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/showcasePr.js")>();
  return { ...actual, fetchShowcasePr: fetchShowcasePrMock };
});

const { GET } = await import("./route.js");

describe("GET /api/showcase-pr", () => {
  beforeEach(() => {
    fetchShowcasePrMock.mockReset();
  });

  it("returns the showcase PR as JSON when one is found", async () => {
    fetchShowcasePrMock.mockResolvedValue({ prNumber: 7, title: "SlopStopper: apply 6 auto-fixes and 6 AI fixes" });

    const response = await GET();
    const data = await response.json();

    expect(data).toEqual({ prNumber: 7, title: "SlopStopper: apply 6 auto-fixes and 6 AI fixes" });
    expect(response.headers.get("Cache-Control")).toContain("s-maxage=3600");
  });

  it("returns null (not an error) when no showcase PR is available, so the client falls back to the static example", async () => {
    fetchShowcasePrMock.mockResolvedValue(undefined);

    const response = await GET();
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toBeNull();
  });
});
