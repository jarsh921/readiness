import type { Check, CheckInput, Finding } from "@readiness/core";
import { checkDnssecEnabled } from "../../dns/dnssec.js";
import { deriveApexDomain } from "../../dns/apexDomain.js";

export const dnssecCheck: Check = {
  id: "security.missing-dnssec",
  domain: "security",
  title: "DNSSEC not enabled",
  description: "Checks whether the domain publishes DNSKEY records — the standard signal that DNSSEC signing is enabled.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    let hostname: string;
    try {
      hostname = deriveApexDomain(input.live.baseUrl);
    } catch {
      return [];
    }

    const enabled = await checkDnssecEnabled(hostname);
    if (enabled) return [];

    return [
      {
        id: "security.missing-dnssec:dnskey",
        checkId: "security.missing-dnssec",
        domain: "security",
        title: "DNSSEC not enabled",
        detail: `No DNSKEY records were found for ${hostname}, indicating DNSSEC is not enabled. Without it, DNS responses for this domain aren't cryptographically signed, leaving cache-poisoning/DNS-spoofing attacks against your domain's resolution theoretically possible — a real but lower-frequency risk than most other findings here.`,
        severity: 3,
        confidence: 0.6,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Enable DNSSEC signing at your DNS provider and add the resulting DS record at your registrar.",
          fixAvailable: false,
          guidance: "Most DNS providers (Cloudflare, Route 53, etc.) have a one-click DNSSEC toggle — after enabling it, add the DS record it gives you at your domain registrar to complete the chain of trust.",
        },
        locator: { url: `https://${hostname}` },
      },
    ];
  },
};
