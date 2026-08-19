import type { Check, CheckInput, Finding } from "@readiness/core";
import { lookupDomainSecurityRecords } from "../../dns/emailSecurityRecords.js";
import { deriveApexDomain } from "../../dns/apexDomain.js";

export const emailDnsSecurityCheck: Check = {
  id: "security.missing-email-dns-records",
  domain: "security",
  title: "missing domain email/DNS security records",
  description: "Checks the domain's DNS for SPF, DMARC, and CAA records — presence only, never policy strength.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    let hostname: string;
    try {
      hostname = deriveApexDomain(input.live.baseUrl);
    } catch {
      return [];
    }

    const records = await lookupDomainSecurityRecords(hostname);
    const findings: Finding[] = [];

    if (!records.hasSpf) {
      findings.push({
        id: "security.missing-email-dns-records:spf",
        checkId: "security.missing-email-dns-records",
        domain: "security",
        title: "no SPF record found",
        detail: `No SPF (v=spf1) TXT record was found for ${hostname}. Without one, mail servers have no way to verify that email claiming to be from your domain actually came from a server you authorized — making it easier to spoof. If this domain never sends email at all, this is a non-issue.`,
        severity: 5,
        confidence: 0.7,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Adds an SPF TXT record listing which servers are allowed to send email as this domain.",
          fixAvailable: false,
          guidance: `Add a TXT record at ${hostname} listing your real mail senders, e.g. "v=spf1 include:_spf.yourprovider.com ~all" — check your email provider's own docs for the exact include: value.`,
        },
      });
    }

    if (!records.hasDmarc) {
      findings.push({
        id: "security.missing-email-dns-records:dmarc",
        checkId: "security.missing-email-dns-records",
        domain: "security",
        title: "no DMARC record found",
        detail: `No DMARC (v=DMARC1) TXT record was found at _dmarc.${hostname}. Without one, there's no policy telling mailbox providers what to do with email that fails SPF/DKIM — and major providers (Gmail, Yahoo) now require DMARC for domains sending bulk mail. If this domain never sends email at all, this is a non-issue.`,
        severity: 6,
        confidence: 0.7,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Adds a DMARC TXT record with at least a monitor-only policy.",
          fixAvailable: false,
          guidance: `Add a TXT record at _dmarc.${hostname} — start with a safe, monitor-only policy like "v=DMARC1; p=none; rua=mailto:you@${hostname}" before tightening to p=quarantine/p=reject once you've confirmed legitimate mail isn't being flagged.`,
        },
      });
    }

    if (!records.hasCaa) {
      findings.push({
        id: "security.missing-email-dns-records:caa",
        checkId: "security.missing-email-dns-records",
        domain: "security",
        title: "no CAA record found",
        detail: `No CAA record was found for ${hostname}. Without one, any publicly trusted Certificate Authority can issue a TLS certificate for this domain — a CAA record restricts that to only the CA(s) you actually use, narrowing one path to certificate misissuance.`,
        severity: 3,
        confidence: 0.6,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: "Adds a CAA record restricting certificate issuance to your actual CA.",
          fixAvailable: false,
          guidance: `Add a CAA record for ${hostname} authorizing the CA you actually use — e.g. "0 issue \\"letsencrypt.org\\"" if you're on Let's Encrypt, or check your host/CDN's own docs for the right value.`,
        },
      });
    }

    return findings;
  },
};
