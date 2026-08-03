import dns from "node:dns/promises";
import net from "node:net";

export interface UrlGuardResult {
  allowed: boolean;
  reason?: string;
}

export type DnsLookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: DnsLookup = (hostname) => dns.lookup(hostname, { all: true });

/**
 * SSRF pre-flight check, required before crawlSite ever launches a browser
 * against a hosted-mode target. The local CLI/dashboard trust the operator
 * to only point this at things they mean to scan; a public endpoint has no
 * such trust boundary — anyone could ask it to fetch an internal service or
 * a cloud metadata endpoint (e.g. 169.254.169.254) reachable from wherever
 * this runs. Checks both the literal hostname (catches http://127.0.0.1/,
 * http://169.254.169.254/ directly) and the DNS-resolved address (catches a
 * public-looking hostname that resolves to a private range) — this raises
 * the bar meaningfully but is not a full DNS-rebinding defense (the actual
 * fetch could still resolve differently at request time); treat it as
 * defense-in-depth, not a complete guarantee.
 */
export async function checkUrlIsSafeToCrawl(rawUrl: string, lookup: DnsLookup = defaultLookup): Promise<UrlGuardResult> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: "not a valid URL" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { allowed: false, reason: `unsupported scheme "${url.protocol}" — only http/https are allowed` };
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (hostname === "localhost") {
    return { allowed: false, reason: '"localhost" is not a scannable target' };
  }

  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      return { allowed: false, reason: `"${hostname}" is a private/reserved address, not a public target` };
    }
    return { allowed: true };
  }

  let resolved: Array<{ address: string }>;
  try {
    resolved = await lookup(hostname);
  } catch {
    return { allowed: false, reason: `could not resolve "${hostname}"` };
  }

  const blocked = resolved.find((r) => isBlockedIp(r.address));
  if (blocked) {
    return { allowed: false, reason: `"${hostname}" resolves to a private/reserved address (${blocked.address}), not a public target` };
  }

  return { allowed: true };
}

function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 127) return true; // loopback
    if (a === 10) return true; // private
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 169 && b === 254) return true; // link-local, includes cloud metadata endpoints
    if (a === 0) return true; // "this network"
    if (a >= 224) return true; // multicast + reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === "::1" || normalized === "::") return true; // loopback / unspecified
    if (/^fe[89ab][0-9a-f]:/.test(normalized)) return true; // link-local fe80::/10
    if (/^f[cd][0-9a-f]{2}:/.test(normalized)) return true; // unique local fc00::/7
    if (normalized.startsWith("::ffff:")) {
      const embedded = normalized.split(":").pop();
      if (embedded && net.isIPv4(embedded)) return isBlockedIp(embedded);
    }
    return false;
  }

  return false;
}
