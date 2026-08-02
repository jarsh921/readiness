import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseModule, generateCode } from "magicast";
import type { ApplyFixesOptions, FixResult } from "./index.js";
import { unifiedDiff } from "./diffUtil.js";

const NEXT_CONFIG_CANDIDATES = ["next.config.js", "next.config.mjs"];

const HEADERS_SNIPPET = `
export default async function headers() {
  return [
    {
      source: "/(.*)",
      headers: [
        { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;" },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
  ];
}
`;

export async function applySecurityHeadersFix(opts: ApplyFixesOptions): Promise<FixResult> {
  const checkId = "security.missing-headers";

  const configFile = await findExistingFile(opts.repoRoot, NEXT_CONFIG_CANDIDATES);
  if (!configFile) {
    return { checkId, files: [], applied: false, skipped: true, reason: "no next.config.js/.mjs found" };
  }

  const fullPath = join(opts.repoRoot, configFile);
  const originalContent = await readFile(fullPath, "utf-8");

  let mod: ReturnType<typeof parseModule>;
  try {
    mod = parseModule(originalContent);
  } catch {
    return { checkId, files: [configFile], applied: false, skipped: true, reason: `could not parse ${configFile}` };
  }

  const exportsRecord = mod.exports as unknown as Record<string, unknown>;
  const defaultExport = exportsRecord.default as Record<string, unknown> | undefined;
  if (!defaultExport || typeof defaultExport !== "object") {
    return {
      checkId,
      files: [configFile],
      applied: false,
      skipped: true,
      reason: `${configFile} has no default-exported config object to modify`,
    };
  }

  if ("headers" in defaultExport) {
    return {
      checkId,
      files: [configFile],
      applied: false,
      skipped: true,
      reason: `${configFile} already exports a headers() function — edit it manually instead of risking an unsafe merge`,
    };
  }

  const snippetMod = parseModule(HEADERS_SNIPPET);
  const snippetExports = snippetMod.exports as unknown as Record<string, unknown>;
  defaultExport.headers = snippetExports.default;

  const { code: newContent } = generateCode(mod);
  const diff = unifiedDiff(configFile, originalContent, newContent);

  if (!opts.dryRun) {
    await writeFile(fullPath, newContent, "utf-8");
  }

  return { checkId, files: [configFile], applied: !opts.dryRun, skipped: false, diffs: [{ file: configFile, diff }] };
}

async function findExistingFile(repoRoot: string, candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    try {
      await readFile(join(repoRoot, candidate), "utf-8");
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}
