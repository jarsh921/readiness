import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const { createDismissal, removeDismissal, getDismissedFindingIds } = await import("./dismissedFindings.js");

describe("createDismissal / removeDismissal", () => {
  beforeEach(() => {
    queryMock.mockReset().mockResolvedValue([]);
  });

  it("inserts with ON CONFLICT DO NOTHING so dismissing twice is a no-op, not an error", async () => {
    await createDismissal("jarsh921", "route-reveal", "security.dependency-cves:xyz");

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT (owner, repo, finding_id) DO NOTHING"), [
      "jarsh921",
      "route-reveal",
      "security.dependency-cves:xyz",
    ]);
  });

  it("deletes by owner/repo/finding_id on undo", async () => {
    await removeDismissal("jarsh921", "route-reveal", "security.dependency-cves:xyz");

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM dismissed_findings"), [
      "jarsh921",
      "route-reveal",
      "security.dependency-cves:xyz",
    ]);
  });
});

describe("getDismissedFindingIds", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("returns a Set of finding ids scoped to one repo", async () => {
    queryMock.mockResolvedValueOnce([{ finding_id: "a:1" }, { finding_id: "b:2" }]);

    const ids = await getDismissedFindingIds("jarsh921", "route-reveal");

    expect(ids).toEqual(new Set(["a:1", "b:2"]));
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("WHERE owner = $1 AND repo = $2"), ["jarsh921", "route-reveal"]);
  });

  it("returns an empty Set for a repo with no dismissals", async () => {
    queryMock.mockResolvedValueOnce([]);
    expect(await getDismissedFindingIds("jarsh921", "brand-new-repo")).toEqual(new Set());
  });
});
