import { GithubRepoSettings } from "../GithubRepoSettings";
import { GithubConnectCta } from "./GithubConnectCta";
import { ShowcasePr } from "./ShowcasePr";
import type { PublicShowcasePr } from "../../lib/showcasePr";
import type { GithubConnectionStatus } from "../../lib/githubConnectionStatus";

interface HeroProps {
  initialShowcasePr: PublicShowcasePr | null;
  initialGithubStatus: GithubConnectionStatus;
}

export function Hero({ initialShowcasePr, initialGithubStatus }: HeroProps) {
  return (
    <section className="flex flex-col gap-10 py-16 sm:py-20">
      <div className="flex flex-col gap-4">
        <h1 className="text-3xl font-semibold leading-tight text-ink sm:text-4xl">
          SlopStopper automatically verifies security, functionality, reliability, observability, and accessibility of
          your app on every push.
        </h1>
        <p className="text-base leading-relaxed text-ink-dim">
          Static checks read your code, your live URL is crawled, an AI agent tests your site, and PRs are
          automatically opened with fixes.
        </p>
        <div className="flex flex-col items-start gap-2 pt-1">
          <GithubConnectCta initialStatus={initialGithubStatus} />
          <GithubRepoSettings initialStatus={initialGithubStatus} />
        </div>
      </div>

      <ShowcasePr initialData={initialShowcasePr} />
    </section>
  );
}
