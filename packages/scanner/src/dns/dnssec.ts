/**
 * Node's built-in dns module (c-ares) doesn't expose DNSKEY/DS lookups or
 * the resolver's AD (Authenticated Data) bit — genuine DNSSEC validation
 * isn't reachable through it. A DNS-over-HTTPS resolver's JSON API is the
 * pragmatic way to get at this: presence of DNSKEY records for a zone is
 * the standard signal that DNSSEC signing is enabled there. Cloudflare's
 * public DoH endpoint already has a precedent in this codebase for
 * third-party DNS/dependency lookups (see ../osv/client.ts for OSV.dev).
 */
export async function checkDnssecEnabled(hostname: string): Promise<boolean> {
  try {
    const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=DNSKEY`, {
      headers: { accept: "application/dns-json" },
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { Answer?: unknown[] };
    return Array.isArray(data.Answer) && data.Answer.length > 0;
  } catch {
    return false;
  }
}
