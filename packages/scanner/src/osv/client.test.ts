import { describe, it, expect, vi, afterEach } from "vitest";
import { queryOsvForDependencies } from "./client.js";

interface VulnDetailFixture {
  id: string;
  summary?: string;
  database_specific?: { severity?: string };
  affected?: unknown[];
}

/**
 * Stubs OSV's two endpoints this client calls: the batch query (returns
 * which package/version pairs have any hits at all, by id only) and the
 * per-id detail lookup (returns the real `affected` ranges this module
 * re-checks against). `batchHits` is keyed by "name@version" -> ids.
 */
function stubOsv(batchHits: Record<string, string[]>, details: VulnDetailFixture[]) {
  const detailsById = new Map(details.map((d) => [d.id, d]));

  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("querybatch")) {
      const body = JSON.parse(init!.body as string) as { queries: Array<{ package: { name: string }; version: string }> };
      const results = body.queries.map((q) => ({ vulns: (batchHits[`${q.package.name}@${q.version}`] ?? []).map((id) => ({ id })) }));
      return new Response(JSON.stringify({ results }), { status: 200 });
    }
    const match = url.match(/\/v1\/vulns\/(.+)$/);
    const id = match?.[1];
    const detail = id ? detailsById.get(id) : undefined;
    if (!detail) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(detail), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("queryOsvForDependencies", () => {
  it("drops a batch hit whose real fixed range is below the installed version (the nanoid false-positive case)", async () => {
    stubOsv({ "nanoid@5.1.5": ["GHSA-28wg-ghj8-5hjv"] }, [
      {
        id: "GHSA-28wg-ghj8-5hjv",
        summary: "nanoid infinite loop",
        affected: [{ ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "5.0.9" }] }] }],
      },
    ]);

    const results = await queryOsvForDependencies(new Map([["nanoid", "5.1.5"]]));

    expect(results).toEqual([]);
  });

  it("keeps a hit whose fixed range is genuinely above the installed version", async () => {
    stubOsv({ "axios@1.10.0": ["GHSA-axios-real"] }, [
      {
        id: "GHSA-axios-real",
        affected: [{ ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "1.12.0" }] }] }],
      },
    ]);

    const results = await queryOsvForDependencies(new Map([["axios", "1.10.0"]]));

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ packageName: "axios", version: "1.10.0" });
    expect(results[0].vulnerabilities.map((v) => v.id)).toEqual(["GHSA-axios-real"]);
    expect(results[0].vulnerabilities[0].fixedVersion).toBe("1.12.0");
  });

  it("picks the applicable range's own fixed version when a vuln has several (the real nanoid shape)", async () => {
    // Real GHSA-28wg-ghj8-5hjv shape: one range for the 0.x-3.x line (fixed
    // 3.3.16), a separate range for the 4.x-5.x line (fixed 5.1.16) — the
    // installed version only falls in one of them, and that range's own
    // fixed value is the correct upgrade target, not the other line's.
    stubOsv({ "nanoid@5.1.5": ["GHSA-28wg-ghj8-5hjv"] }, [
      {
        id: "GHSA-28wg-ghj8-5hjv",
        affected: [
          { ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "3.3.16" }] }] },
          { ranges: [{ type: "SEMVER", events: [{ introduced: "4.0.0" }, { fixed: "5.1.16" }] }] },
        ],
      },
    ]);

    const results = await queryOsvForDependencies(new Map([["nanoid", "5.1.5"]]));

    expect(results).toHaveLength(1);
    expect(results[0].vulnerabilities[0].fixedVersion).toBe("5.1.16");
  });

  it("doesn't set fixedVersion from a last_affected boundary (no exact next-safe version to name)", async () => {
    stubOsv({ "pkg@2.0.0": ["GHSA-last-affected"] }, [
      { id: "GHSA-last-affected", affected: [{ ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { last_affected: "2.0.0" }] }] }] },
    ]);

    const results = await queryOsvForDependencies(new Map([["pkg", "2.0.0"]]));

    expect(results).toHaveLength(1);
    expect(results[0].vulnerabilities[0].fixedVersion).toBeUndefined();
  });

  it("leaves fixedVersion unset on a fail-open (unparseable range) result", async () => {
    stubOsv({ "some-pypi-pkg@1.0": ["GHSA-ecosystem-range"] }, [
      { id: "GHSA-ecosystem-range", affected: [{ ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.0" }] }] }] },
    ]);

    const results = await queryOsvForDependencies(new Map([["some-pypi-pkg", "1.0"]]), "PyPI");

    expect(results).toHaveLength(1);
    expect(results[0].vulnerabilities[0].fixedVersion).toBeUndefined();
  });

  it("treats a version equal to last_affected as still affected, and one above as fixed", async () => {
    stubOsv(
      { "pkg-a@2.0.0": ["GHSA-last-affected"], "pkg-b@2.0.1": ["GHSA-last-affected"] },
      [{ id: "GHSA-last-affected", affected: [{ ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { last_affected: "2.0.0" }] }] }] }],
    );

    const atBoundary = await queryOsvForDependencies(new Map([["pkg-a", "2.0.0"]]));
    expect(atBoundary).toHaveLength(1);

    const pastBoundary = await queryOsvForDependencies(new Map([["pkg-b", "2.0.1"]]));
    expect(pastBoundary).toEqual([]);
  });

  it("matches an exact-versions list without needing a range", async () => {
    stubOsv({ "exact-pkg@1.2.3": ["GHSA-exact"] }, [{ id: "GHSA-exact", affected: [{ versions: ["1.2.2", "1.2.3", "1.2.4"] }] }]);

    const results = await queryOsvForDependencies(new Map([["exact-pkg", "1.2.3"]]));
    expect(results).toHaveLength(1);
  });

  it("drops a hit when the installed version isn't in the advisory's exact-versions list", async () => {
    stubOsv({ "exact-pkg@1.2.5": ["GHSA-exact"] }, [{ id: "GHSA-exact", affected: [{ versions: ["1.2.2", "1.2.3", "1.2.4"] }] }]);

    const results = await queryOsvForDependencies(new Map([["exact-pkg", "1.2.5"]]));
    expect(results).toEqual([]);
  });

  it("fails open (keeps the finding) for a non-SEMVER range type it can't safely evaluate", async () => {
    stubOsv({ "some-pypi-pkg@1.0": ["GHSA-ecosystem-range"] }, [
      { id: "GHSA-ecosystem-range", affected: [{ ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.0" }] }] }] },
    ]);

    const results = await queryOsvForDependencies(new Map([["some-pypi-pkg", "1.0"]]), "PyPI");
    expect(results).toHaveLength(1);
  });

  it("fails open when the vuln detail carries no affected data at all", async () => {
    stubOsv({ "pkg@1.0.0": ["GHSA-no-affected"] }, [{ id: "GHSA-no-affected" }]);

    const results = await queryOsvForDependencies(new Map([["pkg", "1.0.0"]]));
    expect(results).toHaveLength(1);
  });

  it("keeps only the applicable vulnerability when a package has one real hit and one false positive", async () => {
    stubOsv({ "multi-pkg@3.0.0": ["GHSA-real", "GHSA-false-positive"] }, [
      { id: "GHSA-real", affected: [{ ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.0.0" }] }] }] },
      { id: "GHSA-false-positive", affected: [{ ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "2.0.0" }] }] }] },
    ]);

    const results = await queryOsvForDependencies(new Map([["multi-pkg", "3.0.0"]]));
    expect(results).toHaveLength(1);
    expect(results[0].vulnerabilities.map((v) => v.id)).toEqual(["GHSA-real"]);
  });

  it("returns no result for a package with no batch hits at all", async () => {
    stubOsv({}, []);
    const results = await queryOsvForDependencies(new Map([["clean-pkg", "1.0.0"]]));
    expect(results).toEqual([]);
  });
});
