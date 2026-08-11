import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const { setLiveUrl, removeLiveUrl, getLiveUrl } = await import("./repoLiveUrls.js");

describe("setLiveUrl / removeLiveUrl", () => {
  beforeEach(() => {
    queryMock.mockReset().mockResolvedValue([]);
  });

  it("upserts on (owner, repo), replacing any prior value", async () => {
    await setLiveUrl("jarsh921", "widgets", "https://widgets.example.com");

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT (owner, repo) DO UPDATE SET live_url = excluded.live_url"), [
      "jarsh921",
      "widgets",
      "https://widgets.example.com",
    ]);
  });

  it("deletes by owner/repo", async () => {
    await removeLiveUrl("jarsh921", "widgets");

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM repo_live_urls"), ["jarsh921", "widgets"]);
  });
});

describe("getLiveUrl", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("returns the saved URL for a repo that has one", async () => {
    queryMock.mockResolvedValueOnce([{ live_url: "https://widgets.example.com" }]);

    expect(await getLiveUrl("jarsh921", "widgets")).toBe("https://widgets.example.com");
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("WHERE owner = $1 AND repo = $2"), ["jarsh921", "widgets"]);
  });

  it("returns undefined for a repo with no saved URL", async () => {
    queryMock.mockResolvedValueOnce([]);
    expect(await getLiveUrl("jarsh921", "brand-new-repo")).toBeUndefined();
  });
});
