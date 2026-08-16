import { describe, it, expect } from "vitest";
import { deriveApexDomain } from "./apexDomain.js";

describe("deriveApexDomain", () => {
  it("strips a leading www. label", () => {
    expect(deriveApexDomain("https://www.example.com")).toBe("example.com");
  });

  it("leaves a bare apex domain unchanged", () => {
    expect(deriveApexDomain("https://example.com")).toBe("example.com");
  });

  it("does not strip www when it isn't a leading label", () => {
    expect(deriveApexDomain("https://wwwexample.com")).toBe("wwwexample.com");
  });

  it("leaves a genuinely different subdomain unchanged", () => {
    expect(deriveApexDomain("https://app.example.com")).toBe("app.example.com");
  });
});
