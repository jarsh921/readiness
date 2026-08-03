import type { CoverageReport, CoveragePerFile } from "./types.js";

interface FileSummary {
  percent_covered?: number;
}

interface FileEntry {
  summary?: FileSummary;
}

interface CoveragePyJson {
  files?: Record<string, FileEntry>;
}

/** `coverage.py`'s `coverage json` output — per-file percent_covered under files[path].summary. */
export function parseCoveragePy(raw: string, source: string): CoverageReport | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;

  const files = (parsed as CoveragePyJson).files;
  if (!files || typeof files !== "object") return undefined;

  const perFile: CoveragePerFile[] = [];
  for (const [path, entry] of Object.entries(files)) {
    const pct = entry?.summary?.percent_covered;
    if (typeof pct === "number") {
      perFile.push({ rawPath: path, coveredPct: pct });
    }
  }

  return { ecosystem: "pip", source, perFile };
}
