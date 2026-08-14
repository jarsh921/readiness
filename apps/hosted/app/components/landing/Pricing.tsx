import { CheckoutButton } from "../billing/CheckoutButton";
import { TIER_DISPLAY_PRICES, TIER_LIMITS } from "../../lib/entitlements";

interface PlanInfo {
  tier: "free" | "pro" | "team";
  name: string;
  price: string;
  bullets: string[];
}

const PLANS: PlanInfo[] = [
  {
    tier: "free",
    name: "Free",
    price: "$0",
    bullets: ["Unlimited scans", "Deterministic auto-fixes", "Automatic scans on every push / pull request"],
  },
  {
    tier: "pro",
    name: "Pro",
    price: TIER_DISPLAY_PRICES.pro,
    bullets: [
      "Everything in Free",
      "AI-generated fixes / PRs on every scan",
      `${TIER_LIMITS.pro.llm_fix} AI fixes / month`,
      `${TIER_LIMITS.pro.agent_test} agent-test runs / month`,
    ],
  },
  {
    tier: "team",
    name: "Team",
    price: TIER_DISPLAY_PRICES.team,
    bullets: ["Everything in Pro", `${TIER_LIMITS.team.llm_fix} AI fixes / month`, `${TIER_LIMITS.team.agent_test} agent-test runs / month`],
  },
];

export function Pricing() {
  return (
    <section id="pricing" className="flex scroll-mt-8 flex-col gap-6 border-t border-border py-14 sm:py-16">
      <div className="grid gap-4 sm:grid-cols-3">
        {PLANS.map((plan) => (
          <div key={plan.tier} className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
            <div>
              <p className="text-sm font-medium text-ink">{plan.name}</p>
              <p className="mt-1 text-lg font-semibold text-ink">{plan.price}</p>
            </div>
            <ul className="flex flex-1 flex-col gap-1.5">
              {plan.bullets.map((bullet) => (
                <li key={bullet} className="flex items-baseline gap-2 text-xs leading-relaxed text-ink-dim">
                  <span className="text-tier-green">·</span>
                  {bullet}
                </li>
              ))}
            </ul>
            {plan.tier === "free" ? (
              <a
                href="/api/github/connect"
                className="self-start rounded-lg border border-border px-4 py-2 text-sm font-medium text-ink-dim transition-opacity hover:opacity-90"
              >
                Connect to GitHub
              </a>
            ) : (
              <CheckoutButton tier={plan.tier} label={`Subscribe to ${plan.name}`} />
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
