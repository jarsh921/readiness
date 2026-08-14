import { cookies } from "next/headers";
import { GitHubPullRequestError } from "@readiness/scanner";
import { GITHUB_INSTALL_COOKIE_NAME, parseGithubInstall } from "../lib/githubInstallCookie";
import { assertRepoAccess } from "../lib/repoAccess";
import { getPreviousScan } from "../lib/scans";
import { SHOWCASE_OWNER, SHOWCASE_REPO } from "../lib/showcasePr";
import { ScoreBadge } from "../components/ScoreBadge";
import { PunchList } from "../components/PunchList";

function InfoCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-14">
      <h1 className="text-xl font-semibold text-ink">{title}</h1>
      <div className="rounded-xl border border-border bg-surface px-6 py-8 text-center text-ink-dim">{children}</div>
    </main>
  );
}

/**
 * Shared by both /report/[owner]/[repo] (real customer repos, gated behind
 * proving GitHub App installation access) and /report/demo (the one public
 * showcase repo, linked from the landing page — see lib/showcasePr.ts for
 * why that one repo's owner/repo isn't in its URL).
 */
export async function ReportView({ owner, repo }: { owner: string; repo: string }) {
  const isPublicShowcase = owner.toLowerCase() === SHOWCASE_OWNER.toLowerCase() && repo.toLowerCase() === SHOWCASE_REPO.toLowerCase();

  if (!isPublicShowcase) {
    const cookieStore = await cookies();
    const installState = parseGithubInstall(cookieStore.get(GITHUB_INSTALL_COOKIE_NAME)?.value);

    if (!installState) {
      return (
        <InfoCard title={`${owner}/${repo}`}>
          <p>
            Connect this repo's GitHub App installation to view its scan report.{" "}
            <a href="/api/github/connect" className="text-tier-green underline-offset-2 hover:underline">
              Connect a GitHub repo
            </a>
            , then come back to this page.
          </p>
        </InfoCard>
      );
    }

    const appId = process.env.GITHUB_APP_ID;
    const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
    if (!appId || !privateKey) {
      return <InfoCard title={`${owner}/${repo}`}>GitHub scanning isn't configured on this deployment.</InfoCard>;
    }

    try {
      await assertRepoAccess(appId, privateKey, installState.installationId, owner, repo);
    } catch (err) {
      if (err instanceof GitHubPullRequestError) {
        return (
          <InfoCard title={`${owner}/${repo}`}>
            That repo isn't accessible through your connected GitHub installation — reconnect with access to it, or ask whoever installed the app to grant it.
          </InfoCard>
        );
      }
      throw err;
    }
  }

  // The showcase repo is public and owner-controlled, but the owner's own
  // GitHub username still isn't something this page should print for
  // anonymous visitors — just the repo name is enough to identify what's
  // being scanned.
  const displayName = isPublicShowcase ? repo : `${owner}/${repo}`;

  const scan = await getPreviousScan(owner, repo);
  if (!scan || !scan.findings) {
    return <InfoCard title={displayName}>No report on record for this repo yet — it'll appear here after the next scan.</InfoCard>;
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-14">
      <div>
        <h1 className="text-xl font-semibold text-ink">{displayName}</h1>
        <p className="mt-1 text-xs text-ink-faint">
          Scanned {scan.createdAt.toLocaleString()} at commit <span className="font-mono">{scan.commitSha.slice(0, 7)}</span>
        </p>
      </div>
      <ScoreBadge score={scan.readinessScore} />
      <PunchList findings={scan.findings} />
    </main>
  );
}
