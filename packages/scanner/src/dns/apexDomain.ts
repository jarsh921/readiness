/**
 * SPF/DMARC/CAA/DNSSEC are conventionally configured at the organizational/
 * apex domain, not a "www" subdomain a site happens to be served from —
 * checking www.example.com directly would almost always come back empty
 * regardless of whether example.com itself is properly configured. Strips a
 * single leading "www." label, the overwhelmingly common case; anything
 * deeper (e.g. a genuinely separate subdomain with its own DNS setup) is
 * left as-is rather than attempting full public-suffix-list-aware apex
 * resolution, which is more machinery than this heuristic needs.
 */
export function deriveApexDomain(url: string): string {
  const hostname = new URL(url).hostname;
  return hostname.startsWith("www.") ? hostname.slice(4) : hostname;
}
