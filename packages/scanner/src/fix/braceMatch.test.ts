import { describe, expect, it } from "vitest";
import { resolveConfigObjectLiteral } from "./braceMatch.js";

function resolve(content: string) {
  const match = /export\s+default\s+/.exec(content);
  if (!match) throw new Error("fixture missing export default");
  return resolveConfigObjectLiteral(content, match.index + match[0].length);
}

describe("resolveConfigObjectLiteral", () => {
  it("resolves a direct, unwrapped object literal export", () => {
    const content = `export default {\n  foo: 1,\n};\n`;
    const span = resolve(content);
    expect(span).toBeDefined();
    expect(content.slice(span!.openIndex, span!.closeIndex + 1)).toBe("{\n  foo: 1,\n}");
  });

  it("resolves an inline object literal passed to a wrapper call", () => {
    const content = `export default withBundleAnalyzer({\n  foo: 1,\n});\n`;
    const span = resolve(content);
    expect(span).toBeDefined();
    expect(content.slice(span!.openIndex, span!.closeIndex + 1)).toBe("{\n  foo: 1,\n}");
  });

  it("resolves a wrapper call whose first argument is an identifier declared earlier (withSentryConfig pattern)", () => {
    const content = `const nextConfig = {\n  foo: 1,\n};\n\nexport default withSentryConfig(nextConfig, {\n  silent: true,\n});\n`;
    const span = resolve(content);
    expect(span).toBeDefined();
    expect(content.slice(span!.openIndex, span!.closeIndex + 1)).toBe("{\n  foo: 1,\n}");
  });

  it("returns undefined when the wrapper's argument can't be resolved to a declaration", () => {
    const content = `export default withSentryConfig(someImportedConfig, {});\n`;
    expect(resolve(content)).toBeUndefined();
  });

  it("returns undefined for a nested (two-level) wrapper call", () => {
    const content = `const nextConfig = { foo: 1 };\nexport default withA(withB(nextConfig));\n`;
    expect(resolve(content)).toBeUndefined();
  });
});
