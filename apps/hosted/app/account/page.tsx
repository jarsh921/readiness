import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME, getSessionAccount } from "../lib/accounts";
import { getEntitlement } from "../lib/entitlements";
import { getScanHistory } from "../lib/scans";
import { CheckoutButton } from "../components/billing/CheckoutButton";
import { PortalButton } from "../components/billing/PortalButton";

// Display-only figures — Stripe (via the STRIPE_PRICE_ID_PRO/TEAM env vars)
// is the actual source of truth for what gets charged. Keep these in sync
// with whatever Prices are configured there; a mismatch here is a copy bug,
// not a billing bug.
const TIER_DISPLAY_PRICES = { pro: "$29/mo", team: "$79/mo" };

export default async function AccountPage() {
  const cookieStore = await cookies();
  const account = await getSessionAccount(cookieStore.get(SESSION_COOKIE_NAME)?.value);

  if (!account) {
    return (
      <main className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-14">
        <h1 className="text-xl font-semibold text-ink">Account</h1>
        <p className="text-sm text-ink-dim">
          Not signed in. Connecting a GitHub repo on the{" "}
          <a href="/#scan" className="underline">
            scan page
          </a>{" "}
          signs you in — there's no separate login step.
        </p>
      </main>
    );
  }

  const entitlement = await getEntitlement(account.id);
  const scanHistory = await getScanHistory(account.githubLogin);

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-14">
      <div>
        <h1 className="text-xl font-semibold text-ink">Account</h1>
        <p className="mt-1 text-sm text-ink-dim">
          Signed in as <span className="font-mono">{account.githubLogin}</span>
        </p>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
        <p className="text-sm font-medium text-ink">
          Current plan: <span className="capitalize">{entitlement.tier}</span>
        </p>
        <p className="text-xs text-ink-faint">
          This billing period ({entitlement.periodStart.toLocaleDateString()} – {entitlement.periodEnd.toLocaleDateString()}):
        </p>
        <ul className="flex flex-col gap-1 text-xs text-ink-dim">
          <li>
            AI-fix PRs: {entitlement.used.llm_fix} / {entitlement.limits.llm_fix}
          </li>
          <li>
            Agent-test runs: {entitlement.used.agent_test} / {entitlement.limits.agent_test}
          </li>
        </ul>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
        <p className="text-sm font-medium text-ink">Plans</p>
        <p className="text-xs text-ink-faint">Scanning always stays free. Paid plans unlock AI-generated fixes and more agent-test runs.</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {entitlement.tier !== "pro" && <CheckoutButton tier="pro" label={`Upgrade to Pro — ${TIER_DISPLAY_PRICES.pro}`} />}
          {entitlement.tier !== "team" && <CheckoutButton tier="team" label={`Upgrade to Team — ${TIER_DISPLAY_PRICES.team}`} />}
        </div>
        {entitlement.tier !== "free" && <PortalButton />}
      </div>

      {scanHistory.length > 0 && (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
          <p className="text-sm font-medium text-ink">Recent scans</p>
          <p className="text-xs text-ink-faint">Automatic scans from PRs and pushes to your repos' default branch — no action needed to trigger these.</p>
          <ul className="flex flex-col gap-2">
            {scanHistory.map((scan) => (
              <li key={scan.id} className="flex items-center justify-between gap-3 text-xs text-ink-dim">
                <span className="font-mono">
                  {scan.repo}@{scan.commitSha.slice(0, 7)}
                </span>
                <span>
                  {scan.readinessScore}% — {scan.findingsSummary.total} finding{scan.findingsSummary.total === 1 ? "" : "s"}
                </span>
                <span className="text-ink-faint">{scan.createdAt.toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}
