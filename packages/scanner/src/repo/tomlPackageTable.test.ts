import { describe, expect, it } from "vitest";
import { parseTomlPackageTable } from "./tomlPackageTable.js";

describe("parseTomlPackageTable", () => {
  it("parses a real uv.lock-shaped [[package]] block", () => {
    const content = `
version = 1

[[package]]
name = "boto3"
version = "1.43.67"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "botocore" },
]
`;
    expect(parseTomlPackageTable(content)).toEqual([{ name: "boto3", version: "1.43.67" }]);
  });

  it("parses a real Cargo.lock-shaped [[package]] block with a plain string source", () => {
    const content = `
[[package]]
name = "serde"
version = "1.0.195"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abc123"
`;
    expect(parseTomlPackageTable(content)).toEqual([
      { name: "serde", version: "1.0.195", source: "registry+https://github.com/rust-lang/crates.io-index" },
    ]);
  });

  it("omits source when the block has none (e.g. a local workspace member)", () => {
    const content = `
[[package]]
name = "my-crate"
version = "0.1.0"
dependencies = [
 "serde",
]
`;
    expect(parseTomlPackageTable(content)).toEqual([{ name: "my-crate", version: "0.1.0" }]);
  });

  it("parses multiple consecutive blocks, flushing at each [[package]] boundary", () => {
    const content = `
[[package]]
name = "a"
version = "1.0.0"

[[package]]
name = "b"
version = "2.0.0"
`;
    expect(parseTomlPackageTable(content)).toEqual([
      { name: "a", version: "1.0.0" },
      { name: "b", version: "2.0.0" },
    ]);
  });

  it("flushes the last block even with no trailing table header (end of file)", () => {
    const content = `[[package]]
name = "only"
version = "9.9.9"`;
    expect(parseTomlPackageTable(content)).toEqual([{ name: "only", version: "9.9.9" }]);
  });

  it("does not pick up name/version from a nested inline table inside a package block", () => {
    const content = `
[[package]]
name = "outer"
version = "1.0.0"
dependencies = [
    { name = "inner", version = "2.0.0" },
]
`;
    expect(parseTomlPackageTable(content)).toEqual([{ name: "outer", version: "1.0.0" }]);
  });

  it("skips a block missing a version (never emits a partial entry)", () => {
    const content = `
[[package]]
name = "no-version"

[[package]]
name = "has-version"
version = "1.0.0"
`;
    expect(parseTomlPackageTable(content)).toEqual([{ name: "has-version", version: "1.0.0" }]);
  });

  it("returns an empty array for content with no [[package]] tables", () => {
    expect(parseTomlPackageTable("version = 1\nrequires-python = \">=3.10\"\n")).toEqual([]);
  });
});
