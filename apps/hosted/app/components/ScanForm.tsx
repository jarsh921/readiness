"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type { IntakeAnswers } from "@readiness/core";
import {
  buildProjectZipFromFileList,
  buildProjectZipFromDirectoryHandle,
  supportsDirectoryPicker,
  type BuildProjectZipProgress,
  type BuildProjectZipResult,
} from "../lib/buildProjectZip";
import { ProgressBar } from "./ProgressBar";

export interface ScanParams {
  url?: string;
  file?: File;
  coverageReport?: File;
  githubRepo?: string;
  agentTest: boolean;
  agentTestAttested: boolean;
  intake: IntakeAnswers;
}

interface GithubRepoInfo {
  fullName: string;
  private: boolean;
}

interface GithubStatus {
  connected: boolean;
  repos?: GithubRepoInfo[];
  /** The connected installation's id — lets the client deep-link to GitHub's own "Configure" page (the only place a repo can be added to or removed from the app's access). */
  installationId?: number;
  error?: string;
}

// Matches readRepoFromZip's own MAX_COMPRESSED_BYTES — checked here too so
// an oversized file gets instant feedback instead of a round-trip 413.
const MAX_ZIP_BYTES = 4 * 1024 * 1024;

// Must match apps/hosted's own scan route (COVERAGE_REPORT_CONVENTIONAL_PATH)
// — a filename-only upload has no directory info, so only these exact
// conventional basenames can be mapped back to a real report path.
const RECOGNIZED_COVERAGE_REPORT_NAMES = ["coverage-summary.json", "coverage-final.json", "coverage.json", "jacoco.xml"];

const SUPPORTED_ECOSYSTEMS = [
  { label: "JavaScript / TypeScript", detail: "npm" },
  { label: "Python", detail: "pip" },
  { label: "Java", detail: "Maven" },
];

// Same conservative defaults the CLI's --yes flag uses — biased toward
// flagging more, not less, when a question is left unanswered.
const CONSERVATIVE_DEFAULTS: Omit<IntakeAnswers, "source"> = {
  description: "",
  usage: "public",
  monthOneScale: "unknown",
  sensitiveData: "unknown",
  uptimeMonitoringConfigured: false,
};

export function ScanForm({ loading, onSubmit }: { loading: boolean; onSubmit: (params: ScanParams) => void }) {
  const [url, setUrl] = useState("");
  const [urlTouched, setUrlTouched] = useState(false);
  const [file, setFile] = useState<File | undefined>();
  const [fileError, setFileError] = useState<string | undefined>();
  const [pickerMode, setPickerMode] = useState<"folder" | "zip">("folder");
  // Computed client-only (matches SSR/first-hydration output, which has no
  // window) so the fallback <input webkitdirectory> renders on both server
  // and client's first pass, then swaps to the File System Access button
  // shortly after mount if supported — avoids a hydration mismatch.
  const [directoryPickerSupported, setDirectoryPickerSupported] = useState(false);
  const [folderZipping, setFolderZipping] = useState(false);
  const [folderZipProgress, setFolderZipProgress] = useState<BuildProjectZipProgress | undefined>();
  const [folderZipSummary, setFolderZipSummary] = useState<
    { includedCount: number; skippedCount: number; skippedKind: "files" | "directories" } | undefined
  >();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [coverageReport, setCoverageReport] = useState<File | undefined>();
  const [coverageReportError, setCoverageReportError] = useState<string | undefined>();
  const [intake, setIntake] = useState<Omit<IntakeAnswers, "source">>(CONSERVATIVE_DEFAULTS);
  const [intakeTouched, setIntakeTouched] = useState(false);
  const [githubStatus, setGithubStatus] = useState<GithubStatus | undefined>();
  const [selectedGithubRepo, setSelectedGithubRepo] = useState<string | undefined>();
  const [agentTest, setAgentTest] = useState(false);
  const [agentTestAttested, setAgentTestAttested] = useState(false);

  useEffect(() => {
    setDirectoryPickerSupported(supportsDirectoryPicker());
  }, []);

  useEffect(() => {
    fetch("/api/github/repos")
      .then((res) => res.json())
      .then((data: GithubStatus) => {
        setGithubStatus(data);
        if (data.connected && data.repos && data.repos.length > 0) {
          setSelectedGithubRepo((prev) => prev ?? data.repos![0].fullName);
        }
      })
      .catch(() => setGithubStatus({ connected: false }));
  }, []);

  const normalizedUrl = normalizeUrl(url);
  const urlValidation = validateUrl(normalizedUrl);

  const canSubmit =
    !loading &&
    !fileError &&
    !coverageReportError &&
    urlValidation.valid &&
    (normalizedUrl.trim().length > 0 || file !== undefined || selectedGithubRepo !== undefined);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    setFolderZipSummary(undefined);

    if (!picked) {
      setFile(undefined);
      setFileError(undefined);
      return;
    }
    if (!picked.name.toLowerCase().endsWith(".zip")) {
      setFile(undefined);
      setFileError("Please pick a .zip file.");
      return;
    }
    if (picked.size > MAX_ZIP_BYTES) {
      setFile(undefined);
      setFileError(`That zip is ${(picked.size / 1024 / 1024).toFixed(1)}MB — must be under ${MAX_ZIP_BYTES / 1024 / 1024}MB.`);
      return;
    }
    setFile(picked);
    setFileError(undefined);
    // Mutually exclusive with a selected GitHub repo — see the comment in
    // runFolderZip for why.
    setSelectedGithubRepo(undefined);
  }

  async function runFolderZip(build: () => Promise<BuildProjectZipResult>, skippedKind: "files" | "directories") {
    setFolderZipSummary(undefined);
    setFileError(undefined);
    setFolderZipping(true);
    setFolderZipProgress(undefined);

    try {
      const result = await build();
      if (result.file.size > MAX_ZIP_BYTES) {
        setFile(undefined);
        setFileError(
          `That folder is still ${(result.file.size / 1024 / 1024).toFixed(1)}MB after skipping node_modules/build output — must be under ${MAX_ZIP_BYTES / 1024 / 1024}MB. Try a more specific folder (e.g. a single app, not the whole repo).`,
        );
      } else {
        setFile(result.file);
        // Mutually exclusive with a selected GitHub repo — only one project
        // source can actually get scanned (see api/scan/route.ts), so
        // picking one here clears the other rather than leaving it looking
        // selected while being silently ignored.
        setSelectedGithubRepo(undefined);
        setFolderZipSummary({ includedCount: result.includedCount, skippedCount: result.skippedCount, skippedKind });
      }
    } catch (err) {
      setFile(undefined);
      setFileError(err instanceof Error ? `Couldn't zip that folder: ${err.message}` : "Couldn't zip that folder.");
    } finally {
      setFolderZipping(false);
      setFolderZipProgress(undefined);
    }
  }

  async function handleFolderChange(e: ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    await runFolderZip(() => buildProjectZipFromFileList(fileList, setFolderZipProgress), "files");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleDirectoryPickerClick() {
    let dirHandle: FileSystemDirectoryHandle;
    try {
      dirHandle = await window.showDirectoryPicker!();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return; // user cancelled — not an error
      setFileError("Couldn't open the folder picker.");
      return;
    }
    await runFolderZip(() => buildProjectZipFromDirectoryHandle(dirHandle, setFolderZipProgress), "directories");
  }

  function handlePickerChange(e: ChangeEvent<HTMLInputElement>) {
    if (pickerMode === "folder") {
      void handleFolderChange(e);
    } else {
      handleFileChange(e);
    }
  }

  function togglePickerMode() {
    setPickerMode((mode) => (mode === "folder" ? "zip" : "folder"));
    setFile(undefined);
    setFileError(undefined);
    setFolderZipSummary(undefined);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleCoverageReportChange(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    if (!picked) {
      setCoverageReport(undefined);
      setCoverageReportError(undefined);
      return;
    }
    if (!RECOGNIZED_COVERAGE_REPORT_NAMES.includes(picked.name)) {
      setCoverageReport(undefined);
      setCoverageReportError(`Unrecognized filename — expected one of: ${RECOGNIZED_COVERAGE_REPORT_NAMES.join(", ")}.`);
      return;
    }
    setCoverageReport(picked);
    setCoverageReportError(undefined);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (normalizedUrl !== url) setUrl(normalizedUrl);
    if (!urlValidation.valid) setUrlTouched(true);
    if (!canSubmit) return;
    onSubmit({
      url: normalizedUrl.trim() || undefined,
      file,
      coverageReport,
      githubRepo: selectedGithubRepo,
      agentTest: Boolean(normalizedUrl.trim()) && agentTest,
      agentTestAttested,
      intake: {
        ...intake,
        description: intake.description?.trim() || undefined,
        source: intakeTouched ? "interactive" : "default-conservative",
      },
    });
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
          <span className="text-sm text-ink-dim">Your code</span>
                    <p className="text-xs text-ink-faint">Repo checks — dependency CVEs, missing error handling, exposed secrets, and more.</p>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-ink-faint">Code checks currently support:</span>
            {SUPPORTED_ECOSYSTEMS.map((eco) => (
              <span key={eco.label} className="rounded-full border border-border bg-surface-raised px-2.5 py-1 font-mono text-ink-dim">
                {eco.label} <span className="text-ink-faint">({eco.detail})</span>
              </span>
            ))}
          </div>
          <div className="flex flex-col gap-3">
            <p className="text-xs text-ink-faint">
              {"Upload your project " + (pickerMode === "folder" ? "folder" : "zip") + " - "}
                {pickerMode === "folder"
                  ? "We'll skip node_modules, .git, build output, etc. and zip the rest for you."
                  : "Must be under 4MB."}{" "}
                <button type="button" onClick={togglePickerMode} className="text-ink-dim underline-offset-2 hover:text-tier-green hover:underline">
                  {pickerMode === "folder" ? "Upload a .zip instead" : "Select a folder instead"}
                </button>
              </p>
            <label className="flex flex-col gap-1.5 text-sm">
              {pickerMode === "folder" && directoryPickerSupported ? (
                <button
                  type="button"
                  onClick={handleDirectoryPickerClick}
                  disabled={folderZipping}
                  className="self-start rounded-lg border border-border bg-bg px-3 py-1.5 text-sm text-ink-dim transition-colors hover:border-tier-green hover:text-tier-green disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Choose Folder
                </button>
              ) : (
                <input
                  key={pickerMode}
                  ref={fileInputRef}
                  type="file"
                  aria-label={pickerMode === "zip" ? "Upload a .zip of your project" : "Choose your project folder"}
                  accept={pickerMode === "zip" ? ".zip" : undefined}
                  webkitdirectory={pickerMode === "folder" ? "" : undefined}
                  directory={pickerMode === "folder" ? "" : undefined}
                  onChange={handlePickerChange}
                  disabled={folderZipping}
                  className="w-full rounded-lg border border-border bg-bg px-3 py-1.5 text-sm text-ink file:mr-3 file:rounded file:border-0 file:bg-surface-raised file:px-2 file:py-1 file:text-xs file:text-ink-dim disabled:cursor-not-allowed disabled:opacity-60"
                />
              )}
              {folderZipping && (
                <div className="flex flex-col gap-1">
                  <p className="text-xs text-ink-faint">
                    {folderZipProgress?.phase === "zipping"
                      ? "Compressing…"
                      : folderZipProgress?.phase === "reading"
                        ? `Reading files… ${folderZipProgress.completed}/${folderZipProgress.total}`
                        : folderZipProgress?.phase === "scanning"
                          ? `Scanning folder… ${folderZipProgress.foundCount} file${folderZipProgress.foundCount === 1 ? "" : "s"} found`
                          : folderZipProgress?.phase === "filtering"
                            ? `Scanning folder… ${folderZipProgress.completed}/${folderZipProgress.total}`
                            : "Working…"}
                  </p>
                  {folderZipProgress?.phase === "zipping" || folderZipProgress?.phase === "scanning" || !folderZipProgress ? (
                    <ProgressBar indeterminate />
                  ) : (
                    <ProgressBar percent={folderZipProgress.total > 0 ? (folderZipProgress.completed / folderZipProgress.total) * 100 : 0} />
                  )}
                </div>
              )}
              {folderZipSummary && !folderZipping && (
                <p className="text-xs text-tier-green">
                  Zipped {folderZipSummary.includedCount} file{folderZipSummary.includedCount === 1 ? "" : "s"}
                  {folderZipSummary.skippedCount > 0
                    ? `, skipped ${folderZipSummary.skippedCount} ${folderZipSummary.skippedKind} (node_modules, build output, etc.)`
                    : ""}
                  .
                </p>
              )}
              {fileError && <p className="text-xs text-tier-red">{fileError}</p>}
            </label>

            <div className="flex items-center gap-2">
              <div className="h-px flex-1 bg-border" />
              <span className="text-xs text-ink-faint">or</span>
              <div className="h-px flex-1 bg-border" />
            </div>

            <div className="flex flex-col gap-1.5 text-sm">
              {!githubStatus && <p className="text-xs text-ink-faint">Checking connection…</p>}
              {githubStatus && !githubStatus.connected && (
                <a
                  href="/api/github/connect"
                  className="self-start rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink-dim transition-colors hover:border-tier-green hover:text-tier-green"
                >
                  Connect a GitHub Repo
                </a>
              )}
              {githubStatus && githubStatus.connected && githubStatus.repos && githubStatus.repos.length > 0 && (
                <select
                  value={selectedGithubRepo ?? ""}
                  onChange={(e) => {
                    const repo = e.target.value || undefined;
                    setSelectedGithubRepo(repo);
                    // Mutually exclusive with an uploaded folder/zip — see
                    // the comment in runFolderZip for why.
                    if (repo) {
                      setFile(undefined);
                      setFileError(undefined);
                      setFolderZipSummary(undefined);
                      if (fileInputRef.current) fileInputRef.current.value = "";
                    }
                  }}
                  className="w-full rounded-lg border border-border bg-bg px-3 py-2 font-mono text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
                >
                  <option value="">— none —</option>
                  {githubStatus.repos.map((r) => (
                    <option key={r.fullName} value={r.fullName}>
                      {r.fullName}
                      {r.private ? " (private)" : ""}
                    </option>
                  ))}
                </select>
              )}
              {githubStatus && githubStatus.connected && (!githubStatus.repos || githubStatus.repos.length === 0) && (
                <p className="text-xs text-ink-faint">Connected, but no repositories are accessible yet — add one on GitHub to scan it.</p>
              )}
              {githubStatus && githubStatus.connected && githubStatus.installationId && (
                <a
                  href={`https://github.com/settings/installations/${githubStatus.installationId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="self-start text-xs text-ink-faint underline-offset-2 hover:text-tier-green hover:underline"
                >
                  {githubStatus.repos && githubStatus.repos.length > 0 ? "Add or remove repos on GitHub" : "Add a repo on GitHub"} ↗
                </a>
              )}
              {githubStatus?.error && <p className="text-xs text-tier-red">{githubStatus.error}</p>}
            </div>
          </div>

          <details className="group rounded-lg border border-border">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs text-ink-dim hover:text-ink">
              <span>
                Have a coverage report? <span className="text-ink-faint">— only needed if it&apos;s not already in your code</span>
              </span>
              <ChevronIcon className="shrink-0 text-ink-faint transition-transform group-open:rotate-90" />
            </summary>
            <div className="flex flex-col gap-1.5 border-t border-border px-3 py-3 text-sm">
              <span className="text-ink-dim">coverage-summary.json, coverage-final.json, coverage.json, or jacoco.xml</span>
              <input
                type="file"
                accept=".json,.xml"
                onChange={handleCoverageReportChange}
                className="rounded-lg border border-border bg-bg px-3 py-1.5 text-sm text-ink file:mr-3 file:rounded file:border-0 file:bg-surface-raised file:px-2 file:py-1 file:text-xs file:text-ink-dim"
              />
              {coverageReportError && <p className="text-xs text-tier-red">{coverageReportError}</p>}
            </div>
          </details>
        </div>
        <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-ink-dim">Deployed URL</span>
            <p className="text-xs text-ink-faint">Live checks — security headers, broken links, forms — crawled with a real browser.</p>
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onBlur={() => {
                setUrlTouched(true);
                if (normalizedUrl !== url) setUrl(normalizedUrl);
              }}
              placeholder="https://my-app.vercel.app"
              className={`rounded-lg border bg-bg px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-1 ${
                urlTouched && !urlValidation.valid
                  ? "border-tier-red focus:border-tier-red focus:ring-tier-red"
                  : "border-border focus:border-tier-green focus:ring-tier-green"
              }`}
            />
            {urlTouched && !urlValidation.valid && <p className="text-xs text-tier-red">{urlValidation.error}</p>}
          </label>

          <div className="flex flex-col gap-1.5 border-t border-border pt-3">
            <label className={`flex items-start gap-2 text-xs ${normalizedUrl.trim() ? "text-ink" : "cursor-not-allowed text-ink-faint"}`}>
              <input
                type="checkbox"
                checked={agentTest}
                disabled={!normalizedUrl.trim()}
                onChange={(e) => setAgentTest(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-tier-yellow disabled:cursor-not-allowed"
              />
              <span>
                Also agent-test this site — an LLM tests real user flows.
              </span>
            </label>
            {agentTest && normalizedUrl.trim() && (
              <label className="ml-6 flex items-start gap-2 text-xs text-ink-dim">
                <input
                  type="checkbox"
                  checked={agentTestAttested}
                  onChange={(e) => setAgentTestAttested(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-tier-yellow"
                />
                <span>
                  I own this site and authorize test actions against it — allows filling out and submitting forms. Unchecked
                  (default) is read-only: it will click around and check pages, but never fill out or submit anything.
                </span>
              </label>
            )}
          </div>
        </div>
      </div>

      {!url && !file && !selectedGithubRepo && (
        <p className="text-xs text-ink-faint">Give us any combination — a URL alone, code alone, or both.</p>
      )}

      <details open className="group rounded-lg border border-border" onToggle={() => setIntakeTouched(true)}>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm text-ink-dim hover:text-ink">
          <span>
            Context questions <span className="text-ink-faint">— optional, sharpens analysis</span>
          </span>
          <ChevronIcon className="shrink-0 text-ink-faint transition-transform group-open:rotate-90" />
        </summary>
        <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-ink-dim">What does this app let someone do, in one sentence?</span>
            <input
              type="text"
              value={intake.description ?? ""}
              onChange={(e) => setIntake((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="e.g. lets users track expenses and split bills with friends"
              className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Who uses this?</span>
              <select
                value={intake.usage}
                onChange={(e) => setIntake((prev) => ({ ...prev, usage: e.target.value as IntakeAnswers["usage"] }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="public">Strangers / the general public</option>
                <option value="private">Just me or my team</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Expected users in month one</span>
              <select
                value={intake.monthOneScale}
                onChange={(e) => setIntake((prev) => ({ ...prev, monthOneScale: e.target.value as IntakeAnswers["monthOneScale"] }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="<100">Under 100</option>
                <option value="hundreds">Hundreds</option>
                <option value="thousands+">Thousands or more</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Health, financial, gov-ID, or children&apos;s data involved?</span>
              <select
                value={String(intake.sensitiveData)}
                onChange={(e) => setIntake((prev) => ({ ...prev, sensitiveData: parseTriState(e.target.value) }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-ink-dim">Uptime monitoring already set up?</span>
              <select
                value={String(intake.uptimeMonitoringConfigured)}
                onChange={(e) => setIntake((prev) => ({ ...prev, uptimeMonitoringConfigured: parseTriState(e.target.value) }))}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-ink focus:border-tier-green focus:outline-none focus:ring-1 focus:ring-tier-green"
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
                <option value="unknown">Not sure</option>
              </select>
            </label>
          </div>
        </div>
      </details>

      <div className="flex flex-col gap-2 self-start">
        <button
          type="submit"
          disabled={!canSubmit}
          className="self-start rounded-lg border border-tier-green/40 bg-tier-green-dim px-4 py-2 text-sm font-medium text-tier-green transition-opacity enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
        >
          {loading ? "Scanning…" : "Scan"}
        </button>
        {loading && <ProgressBar indeterminate className="w-48" />}
      </div>
    </form>
  );
}

// Nobody types "https://" into a URL field by habit — infer it for a bare
// domain (e.g. "vercel.com", "vercel.com:8080") rather than rejecting it.
// Anything that already names a scheme (ftp://, mailto:, etc. — always via
// "://" for the http/https case this field actually supports) is left alone
// so validateUrl can reject it with an accurate reason instead of silently
// mangling it.
function normalizeUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("://")) return trimmed;
  return `https://${trimmed}`;
}

function validateUrl(value: string): { valid: boolean; error?: string } {
  const trimmed = value.trim();
  if (!trimmed) return { valid: true };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Doesn't look like a valid URL — check for typos." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, error: "URL must be http:// or https:// — other protocols aren't scannable." };
  }

  // The URL constructor percent-encodes junk like spaces into the hostname
  // instead of rejecting it (e.g. "not a url" -> "not%20a%20url"), so it
  // parses "successfully" as nonsense. A real hostname never contains "%".
  if (!parsed.hostname || parsed.hostname.includes("%")) {
    return { valid: false, error: "Doesn't look like a valid URL — check for typos." };
  }

  return { valid: true };
}

function parseTriState(value: string): boolean | "unknown" {
  if (value === "true") return true;
  if (value === "false") return false;
  return "unknown";
}

function ChevronIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" className={`h-3.5 w-3.5 ${className ?? ""}`} aria-hidden="true">
      <path d="M7.5 5l5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
