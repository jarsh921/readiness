import type { Metadata } from "next";
import { LegalPageShell } from "../components/legal/LegalPageShell";

export const metadata: Metadata = {
  title: "Privacy Policy — SlopStopper",
};

export default function PrivacyPolicyPage() {
  return (
    <LegalPageShell title="Privacy Policy">
      <p>
        This policy explains what SlopStopper ("we," "us") collects when you use{" "}
        <span className="font-mono">theslopstopper.com</span> (the "Service"), why, and what choices you have. It's
        written to describe what the product actually does — not boilerplate copied from somewhere else — so it
        should stay accurate as long as it's kept in sync with the product.
      </p>

      <div>
        <h2>Who we are</h2>
        <p>
          SlopStopper is operated by Xclusive Access LLC. You can reach us at{" "}
          <span className="font-mono">support@xclusive-access.com</span> with any question about this policy or your
          data.
        </p>
      </div>

      <div>
        <h2>What we collect, and why</h2>
        <p>
          <strong className="text-ink">Running a scan without connecting GitHub.</strong> If you paste a URL, upload
          code, or run the free CLI, we process what you gave us to produce a scan result and, if you're on the free
          trial, set a signed cookie that just counts how many free agent-test runs you've used — it doesn't
          identify you. Your scan history in that flow lives only in your own browser's local storage; it's never
          sent to our servers.
        </p>
        <p>
          <strong className="text-ink">Connecting a GitHub repo.</strong> There's no separate signup — installing
          our GitHub App and connecting a repo is what creates your account. We store your GitHub user ID and
          username. We don't collect a password or ask for your email directly (GitHub doesn't hand that to us
          unless you've made it public).
        </p>
        <p>
          <strong className="text-ink">Repository content.</strong> To scan a connected repo, we fetch its files
          from GitHub via the permissions you grant when installing the app. We don't keep a permanent copy of your
          source code — each scan reads what it needs and discards it. What we do keep, tied to the repo, is the
          scan's <em>result</em>: the readiness score and a summary of findings, so you can see history and so we
          don't re-flag something you've already dismissed.
        </p>
        <p>
          <strong className="text-ink">AI-generated fixes and automated testing.</strong> If you use the paid
          "open a PR with AI fixes" or "agent test" features, the relevant file contents or a description of your
          app's flows are sent to Anthropic's Claude API to generate the suggested fix or drive the test. This is
          the one place your code leaves GitHub-and-us and goes to a third party — it only happens when you actively
          use one of these features, never on a plain scan.
        </p>
        <p>
          <strong className="text-ink">A live URL you give us.</strong> If you provide a deployed URL (either for a
          one-off scan, or saved so it's checked automatically on every push), our scanner requests pages from it
          the way a normal visitor or crawler would, to check things like broken links, missing security headers,
          and accessibility issues.
        </p>
        <p>
          <strong className="text-ink">Billing.</strong> If you subscribe to a paid plan, Stripe handles your
          payment details directly — we never see or store your card number. We keep only your Stripe customer and
          subscription IDs and a record of what billable actions you've used, so we can enforce your plan's limits.
        </p>
        <p>
          <strong className="text-ink">GitHub webhook events.</strong> For repos with our GitHub App installed, we
          receive push, pull-request, and comment events from GitHub so automatic scans and the AI-fix Q&A flow can
          run without you visiting the site.
        </p>
      </div>

      <div>
        <h2>Cookies</h2>
        <p>
          We use a small number of functional cookies: one to keep you signed in after connecting GitHub, one to
          track free-trial usage (see above), and one used during the GitHub App install flow. None of these are
          advertising or cross-site tracking cookies, and as of this writing we don't run any third-party analytics
          or ad-tracking scripts on the site.
        </p>
      </div>

      <div>
        <h2>Who we share data with</h2>
        <p>To actually run the Service, some data necessarily passes through:</p>
        <ul>
          <li><strong className="text-ink">GitHub</strong> — to read repository content and open pull requests, when you connect a repo.</li>
          <li><strong className="text-ink">Anthropic</strong> — to generate AI fix suggestions and drive agent-based testing, only when you use those features.</li>
          <li><strong className="text-ink">Stripe</strong> — to process payments for paid plans.</li>
          <li><strong className="text-ink">Vercel</strong> — our hosting provider, which runs the Service's servers.</li>
          <li><strong className="text-ink">Neon</strong> — our database provider, which stores account and scan-result data.</li>
        </ul>
        <p>
          We don't sell your data, and we don't share it with anyone else for their own marketing purposes.
        </p>
      </div>

      <div>
        <h2>How long we keep it</h2>
        <p>
          Scan results and account data for a connected repo are kept as long as the account exists — mainly so
          history and "already dismissed" state keep working. Uninstalling the GitHub App stops us from scanning
          the repo further, but doesn't automatically erase past scan history; email us if you'd like it deleted and
          we will. Unauthenticated, browser-local scan history is entirely under your control — clearing your
          browser's storage removes it.
        </p>
      </div>

      <div>
        <h2>Your rights</h2>
        <p>
          You can ask us what we have on you, ask us to correct it, or ask us to delete it, by emailing{" "}
          <span className="font-mono">support@xclusive-access.com</span>. Depending on where you live, you may have
          additional rights under laws like the GDPR or CCPA.
        </p>
      </div>

      <div>
        <h2>Children</h2>
        <p>The Service isn't directed at children, and we don't knowingly collect data from anyone under 13.</p>
      </div>

      <div>
        <h2>Security</h2>
        <p>
          We take reasonable technical measures to protect your data, but — fittingly, given what this product
          scans for — no service can guarantee perfect security. If we become aware of a breach affecting your
          data, we'll notify you.
        </p>
      </div>

      <div>
        <h2>Changes to this policy</h2>
        <p>
          If this policy changes in a material way, we'll update the date at the top of this page and, for
          significant changes, try to let existing users know directly.
        </p>
      </div>

      <div>
        <h2>Contact</h2>
        <p>
          Questions about this policy or your data: <span className="font-mono">support@xclusive-access.com</span>.
        </p>
      </div>
    </LegalPageShell>
  );
}
