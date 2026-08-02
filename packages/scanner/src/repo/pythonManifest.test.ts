import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { parsePythonRequirements } from "./pythonManifest.js";

const FIXTURE_ROOT = join(import.meta.dirname, "../../../../fixtures/sample-python");

describe("parsePythonRequirements", () => {
  it("parses an exact pin", async () => {
    const versions = await parsePythonRequirements(FIXTURE_ROOT);
    expect(versions.get("requests")).toBe("2.31.0");
  });

  it("follows a -r include and picks up its pin", async () => {
    const versions = await parsePythonRequirements(FIXTURE_ROOT);
    expect(versions.get("httpx")).toBe("0.27.0");
  });

  it("strips [extras] and ; env markers before matching", async () => {
    const versions = await parsePythonRequirements(FIXTURE_ROOT);
    expect(versions.get("django")).toBe("4.2.7");
  });

  it("skips unpinned range specifiers", async () => {
    const versions = await parsePythonRequirements(FIXTURE_ROOT);
    expect(versions.has("flask")).toBe(false);
  });

  it("skips git+ URL dependencies", async () => {
    const versions = await parsePythonRequirements(FIXTURE_ROOT);
    expect(versions.has("some-git-dep")).toBe(false);
  });

  it("parses the sentry-sdk pin (used by the error-monitoring check)", async () => {
    const versions = await parsePythonRequirements(FIXTURE_ROOT);
    expect(versions.get("sentry-sdk")).toBe("1.40.0");
  });
});
