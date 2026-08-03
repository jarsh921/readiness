import { describe, expect, it } from "vitest";
import { checkUrlIsSafeToCrawl, type DnsLookup } from "./urlGuard.js";

const resolvesTo = (...addresses: string[]): DnsLookup => async () => addresses.map((address) => ({ address, family: 4 }));
const neverResolves: DnsLookup = async () => {
  throw new Error("ENOTFOUND");
};

describe("checkUrlIsSafeToCrawl", () => {
  it("rejects an invalid URL string", async () => {
    const result = await checkUrlIsSafeToCrawl("not a url");
    expect(result.allowed).toBe(false);
  });

  it("rejects non-http(s) schemes", async () => {
    const result = await checkUrlIsSafeToCrawl("file:///etc/passwd");
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("scheme");
  });

  it('rejects "localhost" directly', async () => {
    const result = await checkUrlIsSafeToCrawl("http://localhost:3000/");
    expect(result.allowed).toBe(false);
  });

  it("rejects a literal loopback IPv4 address", async () => {
    const result = await checkUrlIsSafeToCrawl("http://127.0.0.1/");
    expect(result.allowed).toBe(false);
  });

  it("rejects the AWS/GCP cloud metadata address directly", async () => {
    const result = await checkUrlIsSafeToCrawl("http://169.254.169.254/latest/meta-data/");
    expect(result.allowed).toBe(false);
  });

  it.each(["http://10.0.0.5/", "http://172.16.0.1/", "http://172.31.255.255/", "http://192.168.1.1/"])(
    "rejects private IPv4 range %s",
    async (target) => {
      const result = await checkUrlIsSafeToCrawl(target);
      expect(result.allowed).toBe(false);
    },
  );

  it("does not reject 172.32.x.x — outside the private 172.16-31 range", async () => {
    const result = await checkUrlIsSafeToCrawl("http://172.32.0.1/");
    expect(result.allowed).toBe(true);
  });

  it("rejects a literal IPv6 loopback address", async () => {
    const result = await checkUrlIsSafeToCrawl("http://[::1]/");
    expect(result.allowed).toBe(false);
  });

  it("allows a public IPv4 literal", async () => {
    const result = await checkUrlIsSafeToCrawl("http://93.184.216.34/");
    expect(result.allowed).toBe(true);
  });

  it("allows a public hostname that resolves to a public address", async () => {
    const result = await checkUrlIsSafeToCrawl("https://example.com/", resolvesTo("93.184.216.34"));
    expect(result.allowed).toBe(true);
  });

  it("rejects a public-looking hostname that resolves to a private address (DNS rebinding shape)", async () => {
    const result = await checkUrlIsSafeToCrawl("https://evil.example.com/", resolvesTo("169.254.169.254"));
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("169.254.169.254");
  });

  it("rejects when DNS resolution fails", async () => {
    const result = await checkUrlIsSafeToCrawl("https://does-not-exist.invalid/", neverResolves);
    expect(result.allowed).toBe(false);
  });
});
