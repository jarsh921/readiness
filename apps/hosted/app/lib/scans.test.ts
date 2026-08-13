import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();
vi.mock("./db.js", () => ({ sql: () => queryMock }));

const { recordScan, getPreviousScan, getScanHistory } = await import("./scans.js");

const summary = { counts: { red: 1, yellow: 2, green: 3 }, total: 6, topFindings: [{ title: "x", domain: "security", severity: 8 }] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const findings = [{ id: "security.exposed-secrets:1", checkId: "security.exposed-secrets", domain: "security", title: "x", severity: 8 }] as any;

describe("recordScan", () => {
  it("inserts with the JSONB findings_summary and findings casts, not bare parameters", async () => {
    queryMock.mockReset();
    queryMock.mockResolvedValueOnce([]);

    await recordScan("jarsh921", "route-reveal", "abc123", 74, summary, findings);

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("$5::jsonb"), ["jarsh921", "route-reveal", "abc123", 74, JSON.stringify(summary), JSON.stringify(findings)]);
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("$6::jsonb"), expect.any(Array));
  });
});

describe("getPreviousScan / getScanHistory", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("converts the bigint id to a real number, same class of bug as accounts.ts's earlier fix", async () => {
    queryMock.mockResolvedValueOnce([
      { id: "7", owner: "jarsh921", repo: "route-reveal", commit_sha: "abc123", readiness_score: 74, findings_summary: summary, findings, created_at: "2026-01-01T00:00:00Z" },
    ]);

    const scan = await getPreviousScan("jarsh921", "route-reveal");

    expect(scan?.id).toBe(7);
    expect(typeof scan?.id).toBe("number");
    expect(scan?.readinessScore).toBe(74);
    expect(scan?.findingsSummary).toEqual(summary);
    expect(scan?.findings).toEqual(findings);
  });

  it("maps a null findings column (a row written before it existed) to undefined, not null", async () => {
    queryMock.mockResolvedValueOnce([
      { id: "7", owner: "jarsh921", repo: "route-reveal", commit_sha: "abc123", readiness_score: 74, findings_summary: summary, findings: null, created_at: "2026-01-01T00:00:00Z" },
    ]);

    const scan = await getPreviousScan("jarsh921", "route-reveal");

    expect(scan?.findings).toBeUndefined();
  });

  it("returns undefined when there's no previous scan for this repo", async () => {
    queryMock.mockResolvedValueOnce([]);
    expect(await getPreviousScan("jarsh921", "brand-new-repo")).toBeUndefined();
  });

  it("scopes scan history by owner across every repo they have", async () => {
    queryMock.mockResolvedValueOnce([
      { id: "2", owner: "jarsh921", repo: "route-reveal", commit_sha: "sha2", readiness_score: 80, findings_summary: summary, created_at: "2026-01-02T00:00:00Z" },
      { id: "1", owner: "jarsh921", repo: "StopSlop", commit_sha: "sha1", readiness_score: 60, findings_summary: summary, created_at: "2026-01-01T00:00:00Z" },
    ]);

    const history = await getScanHistory("jarsh921");

    expect(history).toHaveLength(2);
    expect(history.map((s) => s.repo)).toEqual(["route-reveal", "StopSlop"]);
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("WHERE owner = $1"), ["jarsh921", 20]);
  });
});
