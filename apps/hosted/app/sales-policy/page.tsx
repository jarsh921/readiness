import type { Metadata } from "next";
import { LegalPageShell } from "../components/legal/LegalPageShell";

export const metadata: Metadata = {
  title: "Sales & Refund Policy — SlopStopper",
};

export default function SalesPolicyPage() {
  return (
    <LegalPageShell title="Sales & Refund Policy">
      <p>
        This page covers how SlopStopper's paid plans are priced, billed, cancelled, and refunded. It's part of our{" "}
        <a href="/terms" className="underline">Terms of Service</a>.
      </p>

      <div>
        <h2>Plans</h2>
        <p>The Service is offered on three tiers (current pricing is always shown on the site's pricing section):</p>
        <ul>
          <li><strong className="text-ink">Free</strong> — unlimited static and live scans. Up to 3 lifetime free AI-agent test runs without an account.</li>
          <li><strong className="text-ink">Pro</strong> — $29/month. 15 AI-fix pull requests and 15 AI-agent test runs per billing period.</li>
          <li><strong className="text-ink">Team</strong> — $79/month. 50 AI-fix pull requests and 50 AI-agent test runs per billing period.</li>
        </ul>
        <p>
          We may change pricing or plan limits going forward; existing subscribers will be given at least 30 days'
          notice before a change applies to their subscription.
        </p>
      </div>

      <div>
        <h2>Billing</h2>
        <p>
          Paid plans are billed monthly in advance through Stripe and renew automatically until cancelled. Usage
          limits reset at the start of each billing period, based on your actual Stripe billing date — not the
          calendar month.
        </p>
      </div>

      <div>
        <h2>Payment processing</h2>
        <p>
          All payments are processed by Stripe. We never see or store your full card number — only a Stripe
          customer and subscription ID, so we know what plan and usage limits apply to your account.
        </p>
      </div>

      <div>
        <h2>Cancelling</h2>
        <p>
          You can cancel anytime from the billing portal linked on your account page (powered by Stripe). Cancelling
          stops future renewals; you keep access to your plan's features through the end of the billing period
          you've already paid for, then drop to the Free tier.
        </p>
      </div>

      <div>
        <h2>Refunds</h2>
        <p>
          We don't offer partial refunds for unused time in a billing period once it's started. If a charge was made
          in error, or something went wrong with the Service that we should make right, email{" "}
          <span className="font-mono">support@xclusive-access.com</span> within 7 days of the charge and we'll take a look
          in good faith.
        </p>
      </div>

      <div>
        <h2>Taxes</h2>
        <p>
          Prices shown don't include applicable sales tax or VAT, which Stripe calculates and adds at checkout where
          required by law.
        </p>
      </div>

      <div>
        <h2>Contact</h2>
        <p>
          Billing questions: <span className="font-mono">support@xclusive-access.com</span>.
        </p>
      </div>
    </LegalPageShell>
  );
}
