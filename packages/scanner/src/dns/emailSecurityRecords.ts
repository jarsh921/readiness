import { resolveTxt, resolveCaa } from "node:dns/promises";

export interface DomainSecurityRecords {
  hasSpf: boolean;
  hasDmarc: boolean;
  hasCaa: boolean;
}

/**
 * Presence-only checks against a domain's DNS — never evaluates policy
 * strength (e.g. SPF's `~all` vs `-all`, DMARC's `p=` enforcement level).
 * Each lookup is independent and fails closed (treated as "record absent")
 * on any DNS error — NXDOMAIN/ENODATA for a record type that simply isn't
 * configured is the expected, common case here, not a real failure, and a
 * genuine resolver/network error shouldn't crash the whole check either.
 */
export async function lookupDomainSecurityRecords(hostname: string): Promise<DomainSecurityRecords> {
  const [hasSpf, hasDmarc, hasCaa] = await Promise.all([hasSpfRecord(hostname), hasDmarcRecord(hostname), hasCaaRecord(hostname)]);
  return { hasSpf, hasDmarc, hasCaa };
}

async function hasSpfRecord(hostname: string): Promise<boolean> {
  try {
    const records = await resolveTxt(hostname);
    // Each TXT record is returned as an array of string chunks that must be
    // concatenated — DNS TXT values longer than 255 bytes are split across
    // multiple <character-string>s by the protocol, not by the sender's intent.
    return records.some((chunks) => chunks.join("").toLowerCase().startsWith("v=spf1"));
  } catch {
    return false;
  }
}

async function hasDmarcRecord(hostname: string): Promise<boolean> {
  try {
    const records = await resolveTxt(`_dmarc.${hostname}`);
    return records.some((chunks) => chunks.join("").toLowerCase().startsWith("v=dmarc1"));
  } catch {
    return false;
  }
}

async function hasCaaRecord(hostname: string): Promise<boolean> {
  try {
    const records = await resolveCaa(hostname);
    return records.length > 0;
  } catch {
    return false;
  }
}
