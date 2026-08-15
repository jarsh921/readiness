import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, access, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applySentryScaffoldFix,
  CLIENT_CONFIG,
  SERVER_CONFIG,
  EDGE_CONFIG,
  INSTRUMENTATION_CONFIG,
  SENTRY_VERSION,
  PYTHON_SENTRY_INIT_SNIPPET,
  PYTHON_SENTRY_SDK_SPEC,
  JAVA_SENTRY_VERSION,
  DOTNET_SENTRY_VERSION,
  CARGO_SENTRY_VERSION,
} from "./addSentryScaffold.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const ALL_SCAFFOLD_FILES = ["sentry.client.config.ts", "sentry.server.config.ts", "sentry.edge.config.ts", "instrumentation.ts", "package.json"];

describe("applySentryScaffoldFix", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("skips with a reason when no supported ecosystem is present at all", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(result.reason).toContain("no supported ecosystem");
  });

  it("scaffolds all config files and adds the dependency from scratch (no next.config present)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.applied).toBe(true);
    expect(result.files).toEqual(ALL_SCAFFOLD_FILES);
    // No next.config in this fixture, so the wrap can't happen — that must
    // be surfaced, not silently dropped, since client-side capture won't
    // work without it.
    expect(result.reason).toContain("next.config");
    expect(await readFile(join(dir, "sentry.client.config.ts"), "utf-8")).toBe(CLIENT_CONFIG);
    expect(await readFile(join(dir, "sentry.server.config.ts"), "utf-8")).toBe(SERVER_CONFIG);
    expect(await readFile(join(dir, "sentry.edge.config.ts"), "utf-8")).toBe(EDGE_CONFIG);
    expect(await readFile(join(dir, "instrumentation.ts"), "utf-8")).toBe(INSTRUMENTATION_CONFIG);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf-8"));
    expect(pkg.dependencies["@sentry/nextjs"]).toBe(SENTRY_VERSION);
  });

  it("wraps an ESM next.config.mjs that default-exports a bare identifier", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {\n  reactStrictMode: true,\n};\n\nexport default nextConfig;\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toContain("next.config.mjs");
    expect(result.reason).toBeUndefined(); // fully applied this time, nothing to warn about
    const newConfig = await readFile(join(dir, "next.config.mjs"), "utf-8");
    expect(newConfig).toContain('import { withSentryConfig } from "@sentry/nextjs";');
    expect(newConfig).toContain("export default withSentryConfig(nextConfig);");
  });

  it("wraps a CJS next.config.js that default-exports an inline object literal", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.js"), "module.exports = {\n  reactStrictMode: true,\n};\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toContain("next.config.js");
    const newConfig = await readFile(join(dir, "next.config.js"), "utf-8");
    expect(newConfig).toContain('const { withSentryConfig } = require("@sentry/nextjs");');
    expect(newConfig).toContain("module.exports = withSentryConfig({\n  reactStrictMode: true,\n});");
  });

  it("skips the next.config wrap (but still writes everything else) when the export is already wrapped in another function call", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {};\nexport default withBundleAnalyzer(nextConfig);\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).not.toContain("next.config.mjs");
    expect(result.reason).toContain("already wrapped in another function call");
    const unchanged = await readFile(join(dir, "next.config.mjs"), "utf-8");
    expect(unchanged).toBe("const nextConfig = {};\nexport default withBundleAnalyzer(nextConfig);\n");
    // The rest of the scaffold should still have gone through.
    expect(result.files).toContain("sentry.client.config.ts");
  });

  it("skips the next.config wrap when withSentryConfig is already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    const original = "const nextConfig = {};\nexport default withSentryConfig(nextConfig);\n";
    await writeFile(join(dir, "next.config.mjs"), original, "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).not.toContain("next.config.mjs");
    expect(await readFile(join(dir, "next.config.mjs"), "utf-8")).toBe(original);
  });

  it("only writes the missing pieces when some scaffold files already exist", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "@sentry/nextjs": "^8.0.0" } }), "utf-8");
    await writeFile(join(dir, "sentry.client.config.ts"), "already here", "utf-8");
    await writeFile(join(dir, "instrumentation.ts"), "// custom instrumentation, untouched", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["sentry.server.config.ts", "sentry.edge.config.ts"]);
    expect(await readFile(join(dir, "sentry.client.config.ts"), "utf-8")).toBe("already here");
    expect(await readFile(join(dir, "instrumentation.ts"), "utf-8")).toBe("// custom instrumentation, untouched");
    expect(await readFile(join(dir, "sentry.server.config.ts"), "utf-8")).toBe(SERVER_CONFIG);
  });

  it("skips entirely when everything's already present, including the next.config wrap", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "@sentry/nextjs": "^8.0.0" } }), "utf-8");
    await writeFile(join(dir, "sentry.client.config.ts"), CLIENT_CONFIG, "utf-8");
    await writeFile(join(dir, "sentry.server.config.ts"), SERVER_CONFIG, "utf-8");
    await writeFile(join(dir, "sentry.edge.config.ts"), EDGE_CONFIG, "utf-8");
    await writeFile(join(dir, "instrumentation.ts"), INSTRUMENTATION_CONFIG, "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {};\nexport default withSentryConfig(nextConfig);\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [], reason: "Sentry config/dependency already present" });
  });

  it("scaffolds sentry-sdk in requirements.txt and a sentry_init.py for a pip-only project", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "requirements.txt"), "flask\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: ["requirements.txt", "sentry_init.py"], reason: undefined });
    expect(await readFile(join(dir, "requirements.txt"), "utf-8")).toBe(`flask\n${PYTHON_SENTRY_SDK_SPEC}\n`);
    expect(await readFile(join(dir, "sentry_init.py"), "utf-8")).toBe(PYTHON_SENTRY_INIT_SNIPPET);
  });

  it("doesn't duplicate sentry-sdk in requirements.txt if already present, but still adds the init file", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "requirements.txt"), "flask\nsentry-sdk==2.1.0\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(["sentry_init.py"]);
    expect(await readFile(join(dir, "requirements.txt"), "utf-8")).toBe("flask\nsentry-sdk==2.1.0\n");
  });

  it("skips the pip path entirely once both pieces already exist", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "requirements.txt"), `flask\n${PYTHON_SENTRY_SDK_SPEC}\n`, "utf-8");
    await writeFile(join(dir, "sentry_init.py"), "# custom init, untouched", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [], reason: "Sentry config/dependency already present" });
    expect(await readFile(join(dir, "sentry_init.py"), "utf-8")).toBe("# custom init, untouched");
  });

  it("inserts the Sentry dependency into pom.xml's first <dependencies> block", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    const originalPom = "<project>\n  <dependencies>\n    <dependency><groupId>junit</groupId></dependency>\n  </dependencies>\n</project>\n";
    await writeFile(join(dir, "pom.xml"), originalPom, "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: ["pom.xml"], reason: undefined });
    const newPom = await readFile(join(dir, "pom.xml"), "utf-8");
    expect(newPom).toContain(`<artifactId>sentry</artifactId>`);
    expect(newPom).toContain(`<version>${JAVA_SENTRY_VERSION}</version>`);
    expect(newPom).toContain("<dependency><groupId>junit</groupId></dependency>"); // untouched existing dependency
  });

  it("skips pom.xml with a surfaced reason when there's no <dependencies> block to insert into", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "pom.xml"), "<project>\n  <dependencyManagement></dependencyManagement>\n</project>\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(result.reason).toContain("no <dependencies> block");
  });

  it("skips pom.xml silently (no reason) when a Sentry dependency is already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(
      join(dir, "pom.xml"),
      "<project>\n  <dependencies>\n    <dependency><groupId>io.sentry</groupId><artifactId>sentry</artifactId></dependency>\n  </dependencies>\n</project>\n",
      "utf-8",
    );

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [], reason: "Sentry config/dependency already present" });
  });

  it("inserts the Sentry PackageReference into the sole .csproj's first <ItemGroup>", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    const originalCsproj = '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n    <PackageReference Include="Newtonsoft.Json" Version="13.0.1" />\n  </ItemGroup>\n</Project>\n';
    await writeFile(join(dir, "MyApp.csproj"), originalCsproj, "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: ["MyApp.csproj"], reason: undefined });
    const newCsproj = await readFile(join(dir, "MyApp.csproj"), "utf-8");
    expect(newCsproj).toContain('<PackageReference Include="Sentry.AspNetCore" Version="' + DOTNET_SENTRY_VERSION + '" />');
    expect(newCsproj).toContain('<PackageReference Include="Newtonsoft.Json" Version="13.0.1" />'); // untouched existing reference
  });

  it("skips .csproj with a surfaced reason when there's no <ItemGroup> to insert into", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "MyApp.csproj"), '<Project Sdk="Microsoft.NET.Sdk.Web">\n</Project>\n', "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(result.reason).toContain("no <ItemGroup>");
  });

  it("skips .csproj silently (no reason) when a Sentry package reference is already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(
      join(dir, "MyApp.csproj"),
      '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n    <PackageReference Include="Sentry.AspNetCore" Version="4.0.0" />\n  </ItemGroup>\n</Project>\n',
      "utf-8",
    );

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [], reason: "Sentry config/dependency already present" });
  });

  it("declines with a clear reason when multiple .csproj files exist — guessing which is the web app would be wrong more often than right", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "MyApp.csproj"), '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n  </ItemGroup>\n</Project>\n', "utf-8");
    await mkdir(join(dir, "MyApp.Tests"));
    await writeFile(join(dir, "MyApp.Tests", "MyApp.Tests.csproj"), '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n  </ItemGroup>\n</Project>\n', "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(result.reason).toContain("found 2 .csproj files");
    expect(await readFile(join(dir, "MyApp.csproj"), "utf-8")).not.toContain("Sentry"); // untouched, not guessed at
  });

  it("skips bin/ and obj/ build-output directories when searching for .csproj files", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "MyApp.csproj"), '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n  </ItemGroup>\n</Project>\n', "utf-8");
    await mkdir(join(dir, "obj"), { recursive: true });
    await writeFile(join(dir, "obj", "MyApp.csproj.nuget.g.props"), "<Project></Project>\n", "utf-8"); // not a decoy .csproj itself, just confirms obj/ isn't walked into for one
    await mkdir(join(dir, "bin", "Debug"), { recursive: true });

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    // Still finds exactly the one real .csproj at root — bin/obj presence
    // alone shouldn't cause a false "multiple .csproj" decline.
    expect(result).toMatchObject({ applied: true, skipped: false, files: ["MyApp.csproj"] });
  });

  it("inserts the sentry dependency into the sole Cargo.toml's [dependencies] table", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    const originalCargoToml = '[package]\nname = "app"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1.0"\n';
    await writeFile(join(dir, "Cargo.toml"), originalCargoToml, "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: ["Cargo.toml"], reason: undefined });
    const newCargoToml = await readFile(join(dir, "Cargo.toml"), "utf-8");
    expect(newCargoToml).toContain(`sentry = "${CARGO_SENTRY_VERSION}"`);
    expect(newCargoToml).toContain('serde = "1.0"'); // untouched existing dependency
  });

  it("skips Cargo.toml with a surfaced reason when there's no [dependencies] table to insert into", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "Cargo.toml"), '[package]\nname = "app"\nversion = "0.1.0"\n', "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(result.reason).toContain("no [dependencies]");
  });

  it("skips Cargo.toml silently (no reason) when a sentry dependency is already present", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "Cargo.toml"), '[package]\nname = "app"\n\n[dependencies]\nsentry = "0.32"\n', "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [], reason: "Sentry config/dependency already present" });
  });

  it("declines with a clear reason for a workspace with no root [dependencies] table — guessing which member crate is the entry point would be wrong more often than right", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "Cargo.toml"), '[workspace]\nmembers = ["app", "helper"]\n', "utf-8");
    await mkdir(join(dir, "app"));
    await writeFile(join(dir, "app", "Cargo.toml"), '[package]\nname = "app"\n\n[dependencies]\n', "utf-8");
    await mkdir(join(dir, "helper"));
    await writeFile(join(dir, "helper", "Cargo.toml"), '[package]\nname = "helper"\n\n[dependencies]\n', "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: false, skipped: true, files: [] });
    expect(result.reason).toContain("found 3 Cargo.toml files");
    expect(await readFile(join(dir, "app", "Cargo.toml"), "utf-8")).not.toContain("sentry"); // untouched, not guessed at
  });

  it("targets the workspace root Cargo.toml when it has its own [dependencies] table (binary crate case)", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "Cargo.toml"), '[package]\nname = "app"\n\n[dependencies]\nserde = "1.0"\n\n[workspace]\nmembers = ["helper"]\n', "utf-8");
    await mkdir(join(dir, "helper"));
    await writeFile(join(dir, "helper", "Cargo.toml"), '[package]\nname = "helper"\n\n[dependencies]\n', "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result).toMatchObject({ applied: true, skipped: false, files: ["Cargo.toml"] });
    expect(await readFile(join(dir, "Cargo.toml"), "utf-8")).toContain(`sentry = "${CARGO_SENTRY_VERSION}"`);
  });

  it("handles an npm+pip monorepo in one pass, scaffolding both", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "requirements.txt"), "flask\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: false });

    expect(result.files).toEqual(expect.arrayContaining([...ALL_SCAFFOLD_FILES, "requirements.txt", "sentry_init.py"]));
    expect(await readFile(join(dir, "sentry_init.py"), "utf-8")).toBe(PYTHON_SENTRY_INIT_SNIPPET);
  });

  it("does not write to disk in dry-run mode", async () => {
    dir = await mkdtemp(join(tmpdir(), "readiness-sentry-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf-8");
    await writeFile(join(dir, "next.config.mjs"), "const nextConfig = {};\nexport default nextConfig;\n", "utf-8");

    const result = await applySentryScaffoldFix({ repoRoot: dir, dryRun: true });

    expect(result.applied).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.files).toEqual([...ALL_SCAFFOLD_FILES, "next.config.mjs"]);
    expect(await exists(join(dir, "sentry.client.config.ts"))).toBe(false);
    expect(await exists(join(dir, "instrumentation.ts"))).toBe(false);
    expect(await readFile(join(dir, "next.config.mjs"), "utf-8")).toBe("const nextConfig = {};\nexport default nextConfig;\n");
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf-8"));
    expect(pkg.dependencies).toBeUndefined();
  });
});
