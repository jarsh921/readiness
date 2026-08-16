import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const { setFixMode, getFixMode } = await import("./repoFixModes.js");

describe("setFixMode", () => {
  beforeEach(() => {
    queryMock.mockReset().mockResolvedValue([]);
  });

  it("upserts on (owner, repo), replacing any prior value", async () => {
    await setFixMode("jarsh921", "widgets", "issue");

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT (owner, repo) DO UPDATE SET mode = excluded.mode"), [
      "jarsh921",
      "widgets",
      "issue",
    ]);
  });
});

describe("getFixMode", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("returns the saved mode for a repo that has one", async () => {
    queryMock.mockResolvedValueOnce([{ mode: "issue" }]);

    expect(await getFixMode("jarsh921", "widgets")).toBe("issue");
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("WHERE owner = $1 AND repo = $2"), ["jarsh921", "widgets"]);
  });

  it("defaults to 'pr' for a repo with no saved mode — today's existing behavior", async () => {
    queryMock.mockResolvedValueOnce([]);
    expect(await getFixMode("jarsh921", "brand-new-repo")).toBe("pr");
  });
});
