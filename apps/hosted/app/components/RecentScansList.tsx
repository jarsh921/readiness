"use client";

import type { ScanRecord } from "../lib/scans";
import { OpenFixPrButton } from "./OpenFixPrButton";

/**
 * Client component so date formatting runs in the visitor's own browser
 * timezone, not the server's. AccountPage is a server component — its
 * `.toLocaleDateString()` was running in Vercel's server timezone (UTC),
 * so anything scanned after 8pm US Eastern rendered tomorrow's date
 * (found live: a 10:40pm Eastern scan showed as "8/12" while it was still
 * "8/11" locally). `createdAt` crosses the server/client boundary fine as
 * a real Date (Next.js's RSC flight protocol serializes it natively).
 */
export function RecentScansList({ scans }: { scans: ScanRecord[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {scans.map((scan) => (
        <li key={scan.id} className="flex flex-wrap items-center justify-between gap-3 text-xs text-ink-dim">
          <span className="font-mono">
            {scan.repo}@{scan.commitSha.slice(0, 7)}
          </span>
          <span>
            {scan.readinessScore}% — {scan.findingsSummary.total} finding{scan.findingsSummary.total === 1 ? "" : "s"}
          </span>
          <span className="text-ink-faint">{scan.createdAt.toLocaleDateString()}</span>
          {scan.findingsSummary.total > 0 && <OpenFixPrButton owner={scan.owner} repo={scan.repo} />}
        </li>
      ))}
    </ul>
  );
}
