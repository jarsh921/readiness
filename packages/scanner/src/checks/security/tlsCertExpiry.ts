import type { Check, CheckInput, Finding } from "@readiness/core";
import { getCertificateInfo } from "../../tls/certInfo.js";

const EXPIRING_SOON_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const tlsCertExpiryCheck: Check = {
  id: "security.tls-cert-expiry",
  domain: "security",
  title: "TLS certificate invalid or expiring soon",
  description: "Connects to the target over TLS and checks whether its certificate is currently valid, trusted, and not close to expiry.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    let hostname: string;
    try {
      const url = new URL(input.live.baseUrl);
      if (url.protocol !== "https:") return []; // no TLS surface to check
      hostname = url.hostname;
    } catch {
      return [];
    }

    const cert = await getCertificateInfo(hostname);
    if (!cert) return []; // couldn't establish a TLS connection at all — nothing to report here

    // Node's own chain validation already rejects an expired leaf cert as an
    // authorization failure (authorizationError "CERT_HAS_EXPIRED") rather
    // than reporting authorized:true with a past validTo — verified live
    // against badssl.com's expired.badssl.com. Route that specific case to
    // the more actionable "expired" finding instead of the generic
    // "invalid/untrusted" one; every other authorization failure (wrong
    // hostname, self-signed, untrusted CA) keeps the generic finding.
    if (!cert.authorized && cert.authorizationError !== "CERT_HAS_EXPIRED") {
      return [
        {
          id: "security.tls-cert-expiry:invalid",
          checkId: "security.tls-cert-expiry",
          domain: "security",
          title: "TLS certificate is not valid/trusted",
          detail: `The certificate presented by ${hostname} failed validation: ${cert.authorizationError ?? "unknown reason"}. Browsers will show visitors a security warning until this is fixed.`,
          severity: 9,
          confidence: 0.85,
          applicability: 1,
          remediationTier: "red",
          remediation: {
            summary: "Replace the certificate with a valid one from a trusted CA covering this hostname.",
            fixAvailable: false,
            guidance: "Check your host/CDN's TLS configuration — a common cause is a certificate that doesn't cover this exact hostname, or one that failed to renew and fell back to a self-signed/expired cert.",
          },
          locator: { url: input.live.baseUrl },
        },
      ];
    }

    if (!cert.validTo) return [];
    const validTo = new Date(cert.validTo);
    if (Number.isNaN(validTo.getTime())) return [];

    const daysRemaining = (validTo.getTime() - Date.now()) / MS_PER_DAY;

    if (cert.authorizationError === "CERT_HAS_EXPIRED" || daysRemaining < 0) {
      return [
        {
          id: "security.tls-cert-expiry:expired",
          checkId: "security.tls-cert-expiry",
          domain: "security",
          title: "TLS certificate has expired",
          detail: `The certificate presented by ${hostname} expired on ${cert.validTo}. Visitors will see a security warning until it's renewed.`,
          severity: 10,
          confidence: 0.95,
          applicability: 1,
          remediationTier: "red",
          remediation: {
            summary: "Renew the TLS certificate immediately.",
            fixAvailable: false,
            guidance: "Most hosts (Vercel, Cloudflare, Let's Encrypt via certbot) auto-renew — an expired cert usually means auto-renewal broke silently. Check your provider's dashboard/logs.",
          },
          locator: { url: input.live.baseUrl },
        },
      ];
    }

    if (daysRemaining <= EXPIRING_SOON_DAYS) {
      const daysRemainingRounded = Math.floor(daysRemaining);
      return [
        {
          id: "security.tls-cert-expiry:expiring-soon",
          checkId: "security.tls-cert-expiry",
          domain: "security",
          title: "TLS certificate expires soon",
          detail: `The certificate presented by ${hostname} expires on ${cert.validTo} (in ${daysRemainingRounded} day${daysRemainingRounded === 1 ? "" : "s"}).`,
          severity: 6,
          confidence: 0.9,
          applicability: 1,
          remediationTier: "yellow",
          remediation: {
            summary: "Confirm auto-renewal is configured, or renew manually before it lapses.",
            fixAvailable: false,
            guidance: "Most hosts auto-renew certificates well before expiry — if this one is close, check that auto-renewal is actually working rather than waiting for it to lapse.",
          },
          locator: { url: input.live.baseUrl },
        },
      ];
    }

    return [];
  },
};
