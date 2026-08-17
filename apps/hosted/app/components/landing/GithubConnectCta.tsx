import type { GithubConnectionStatus } from "../../lib/githubConnectionStatus";

interface GithubConnectCtaProps {
  /** Fetched server-side (see app/page.tsx) — no client fetch here at all, unlike the previous version, which meant this always rendered nothing until its own useEffect fetch resolved. */
  initialStatus: GithubConnectionStatus;
}

export function GithubConnectCta({ initialStatus }: GithubConnectCtaProps) {
  if (initialStatus.connected) {
    return <p className="text-sm font-medium text-tier-green">Your GitHub is already connected.</p>;
  }

  return (
    <>
      <a
        href="/api/github/connect"
        className="rounded-lg border border-tier-green/40 bg-tier-green-dim px-5 py-2.5 text-sm font-medium text-tier-green transition-opacity hover:opacity-90"
      >
        Connect your GitHub for free
      </a>
      <a href="#scan" className="text-sm text-ink-faint underline-offset-2 hover:text-ink-dim hover:underline">
        Prefer to test a project first?
      </a>
    </>
  );
}
