import { describe, it, expect, vi, afterEach } from "vitest";
import { createTarGzip } from "nanotar";
import { readRepoFromGitHub, GitHubRepoFetchError } from "./readRepoFromGitHub.js";

async function fakeGitHubResponse(files: Record<string, string>, prefix = "acme-widgets-abc1234"): Promise<Response> {
  const entries = Object.entries(files).map(([name, data]) => ({ name: `${prefix}/${name}`, data }));
  const gzipped = await createTarGzip(entries);
  return new Response(gzipped, { status: 200 });
}

function stubFetch(response: Response | Error) {
  const fn = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readRepoFromGitHub", () => {
  it("fetches, decompresses, and strips the common GitHub-style top-level prefix", async () => {
    stubFetch(await fakeGitHubResponse({ "package.json": '{"name":"acme"}', "src/index.ts": "export {}" }));

    const { repo } = await readRepoFromGitHub("fake-token", "acme", "widgets");
    expect(await repo.readFile("package.json")).toBe('{"name":"acme"}');
    expect(await repo.readFile("src/index.ts")).toBe("export {}");
  });

  it("passes the installation token as a Bearer header on the tarball request", async () => {
    const fetchMock = stubFetch(await fakeGitHubResponse({ "package.json": "{}" }));
    await readRepoFromGitHub("secret-token-123", "acme", "widgets");

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("acme/widgets/tarball");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer secret-token-123" });
  });

  it("skips hard-excluded paths (node_modules) but keeps real source", async () => {
    stubFetch(
      await fakeGitHubResponse({
        "package.json": "{}",
        "node_modules/lodash/index.js": "module.exports = {}",
      }),
    );

    const { repo, warnings } = await readRepoFromGitHub("token", "acme", "widgets");
    const matched = await repo.glob(["**/*"]);
    expect(matched).not.toContain("node_modules/lodash/index.js");
    expect(matched).toContain("package.json");
    expect(warnings.some((w) => w.includes("excluded paths"))).toBe(true);
  });

  it("still strips the common prefix when a small number of outlier entries don't share it", async () => {
    // Reproduces a real tarball quirk found live: a handful of entries can
    // slip through with a different (or absent) top-level segment. The old
    // all-or-nothing consensus check let one outlier disable stripping for
    // every real file; this asserts stripping still happens for the
    // dominant prefix, and the outlier itself is simply dropped rather than
    // corrupting a path.
    const prefix = "acme-widgets-abc1234";
    const entries = [
      { name: `${prefix}/package.json`, data: '{"name":"acme"}' },
      { name: `${prefix}/src/index.ts`, data: "export {}" },
      { name: "some-outlier-entry-with-no-shared-prefix.txt", data: "not real repo content" },
    ];
    const gzipped = await createTarGzip(entries);
    stubFetch(new Response(gzipped, { status: 200 }));

    const { repo } = await readRepoFromGitHub("token", "acme", "widgets");
    expect(await repo.readFile("package.json")).toBe('{"name":"acme"}');
    expect(await repo.readFile("src/index.ts")).toBe("export {}");
    const matched = await repo.glob(["**/*"]);
    expect(matched).not.toContain("some-outlier-entry-with-no-shared-prefix.txt");
    expect(matched).not.toContain(`${prefix}/package.json`); // never left un-stripped
  });

  it("throws GitHubRepoFetchError when GitHub returns a non-ok status", async () => {
    stubFetch(new Response("not found", { status: 404 }));
    await expect(readRepoFromGitHub("token", "acme", "missing-repo")).rejects.toBeInstanceOf(GitHubRepoFetchError);
  });

  it("throws GitHubRepoFetchError when the compressed response body exceeds the size budget", async () => {
    // The size check runs on the raw response bytes before gunzip is ever
    // attempted, so this doesn't need to be a real gzip stream — oversized
    // garbage bytes exercise the same early-rejection path.
    const oversized = new Uint8Array(51 * 1024 * 1024);
    stubFetch(new Response(oversized, { status: 200 }));
    await expect(readRepoFromGitHub("token", "acme", "widgets")).rejects.toBeInstanceOf(GitHubRepoFetchError);
  });

  it("wraps a network failure in GitHubRepoFetchError", async () => {
    stubFetch(new Error("ECONNRESET"));
    await expect(readRepoFromGitHub("token", "acme", "widgets")).rejects.toBeInstanceOf(GitHubRepoFetchError);
  });
});
