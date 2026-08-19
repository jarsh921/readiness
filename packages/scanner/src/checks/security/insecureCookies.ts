import type { Check, CheckInput, Finding } from "@readiness/core";

interface CookieFlags {
  name: string;
  missingSecure: boolean;
  missingHttpOnly: boolean;
  missingSameSite: boolean;
}

function parseCookieFlags(rawSetCookie: string): CookieFlags {
  const parts = rawSetCookie.split(";").map((p) => p.trim());
  const name = parts[0]?.split("=")[0]?.trim() || "unknown";
  const attributes = parts.slice(1).map((p) => p.toLowerCase());
  return {
    name,
    missingSecure: !attributes.includes("secure"),
    missingHttpOnly: !attributes.includes("httponly"),
    missingSameSite: !attributes.some((a) => a.startsWith("samesite")),
  };
}

export const insecureCookiesCheck: Check = {
  id: "security.insecure-cookies",
  domain: "security",
  title: "cookie missing security flags",
  description: "Checks Set-Cookie headers on the live response for the Secure, HttpOnly, and SameSite attributes.",
  requires: ["live"],
  async run(input: CheckInput): Promise<Finding[]> {
    if (!input.live) return [];

    const home = await input.live.fetchPage("/");
    const rawCookies = home.headers.getSetCookie?.() ?? [];
    if (rawCookies.length === 0) return [];

    const findings: Finding[] = [];
    for (const raw of rawCookies) {
      const cookie = parseCookieFlags(raw);
      const missing: string[] = [];
      if (cookie.missingSecure) missing.push("Secure");
      if (cookie.missingHttpOnly) missing.push("HttpOnly");
      if (cookie.missingSameSite) missing.push("SameSite");
      if (missing.length === 0) continue;

      // Secure/HttpOnly gaps mean the cookie can leak over plain HTTP or be
      // read by injected JS (XSS) — worse than a SameSite gap, which is a
      // CSRF-adjacent risk already partly covered by the dedicated CSRF check.
      const severity = cookie.missingSecure || cookie.missingHttpOnly ? 6 : 4;

      findings.push({
        id: `security.insecure-cookies:${cookie.name}`,
        checkId: "security.insecure-cookies",
        domain: "security",
        title: `cookie "${cookie.name}" missing ${missing.join("/")}`,
        detail: `The cookie "${cookie.name}" is set without: ${missing.join(", ")}. Missing Secure lets it be sent over plain HTTP; missing HttpOnly lets JavaScript (including injected/XSS'd scripts) read it; missing SameSite widens what cross-site requests can carry it.`,
        severity,
        confidence: 0.7,
        applicability: 1,
        remediationTier: "yellow",
        remediation: {
          summary: `Add ${missing.join("/")} to this cookie.`,
          fixAvailable: false,
          guidance: "Set Secure, HttpOnly, and SameSite=Lax (or Strict) when issuing this cookie — most frameworks/session libraries expose these as cookie options rather than requiring you to build the header string by hand.",
        },
        locator: { url: input.live.baseUrl },
      });
    }

    return findings;
  },
};
