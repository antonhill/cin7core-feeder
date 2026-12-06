import { describe, expect, it } from "vitest";
import { allowedEmbedSrc, buildCsp, EU_POLICY, parseRegion, policyFor, REGION_POLICIES, REGIONS, US_POLICY, type RegionPolicy } from "../lib/embed-policy";
import { NextRequest } from "next/server";
import { proxy, securityHeaders } from "../proxy";

// EU compatibility (owner directive 2026-12-06). The EU policy is VENDOR-STATED (DocuSeal's written
// answer and published CSP page, 2026-12-06) and still needs one observed EU test-mode run.
const EU_TEST: RegionPolicy = EU_POLICY;
const dir = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";
const US_HOSTS = /docuseal\.com|docuseal\.s3/;

describe("region policy table", () => {
  it("knows exactly two regions with their pinned policies", () => {
    expect(REGIONS).toEqual(["com", "eu"]);
    expect(REGION_POLICIES.com).toBe(US_POLICY);
    expect(REGION_POLICIES.eu).toBe(EU_POLICY);
  });
  it("the EU policy is exactly what DocuSeal stated in writing: script, data-host, hosts; no eID host", () => {
    expect(EU_POLICY).toEqual({
      appOrigin: "https://docuseal.eu",
      scriptSrc: "https://cdn.docuseal.eu/js/form.js",
      scriptOrigin: "https://cdn.docuseal.eu",
      pageImageOrigins: ["https://docuseal-eu.s3.eu-west-1.amazonaws.com"],
      hostAttribute: "docuseal.eu",
      styleFontOrigins: ["https://docuseal.eu"],
    });
    expect(JSON.stringify(EU_POLICY)).not.toMatch(/eideasy|docuseal\.com/);
  });
  it("selection is explicit: only exact 'com' or 'eu', nothing derived or defaulted", () => {
    expect(parseRegion("com")).toBe("com");
    expect(parseRegion("eu")).toBe("eu");
    for (const v of [undefined, null, "", "EU", " eu", "us", "docuseal.eu", "https://docuseal.eu"]) expect(parseRegion(v as string)).toBeNull();
  });
  it("policyFor fails closed for a missing region and for a region with no policy", () => {
    expect(policyFor(null)).toBeNull();
    expect(policyFor(undefined)).toBeNull();
    expect(policyFor("com")).toBe(US_POLICY);
    expect(policyFor("eu")).toBe(EU_POLICY);
    expect(policyFor("eu", { com: US_POLICY, eu: null })).toBeNull();
  });
  it("every verified policy uses exact https origins: no wildcard, no path, no port, no credentials", () => {
    for (const p of [US_POLICY, EU_TEST]) {
      for (const o of [p.appOrigin, p.scriptOrigin, ...p.pageImageOrigins]) {
        expect(o).toMatch(/^https:\/\/[a-z0-9.-]+$/);
        expect(o).not.toContain("*");
      }
      expect(p.scriptSrc.startsWith(`${p.scriptOrigin}/`)).toBe(true);
    }
  });
});

describe("CSP per region", () => {
  it("US policy: exactly the verified US origins (unchanged)", () => {
    const csp = buildCsp("n", US_POLICY);
    expect(dir(csp, "script-src")).toBe("script-src 'self' 'nonce-n' 'strict-dynamic' https://cdn.docuseal.com");
    expect(dir(csp, "frame-src")).toBe("frame-src https://docuseal.com");
    expect(dir(csp, "form-action")).toBe("form-action https://docuseal.com");
    expect(dir(csp, "connect-src")).toBe("connect-src 'self' https://cdn.docuseal.com https://docuseal.com");
    expect(dir(csp, "img-src")).toContain("https://docuseal.s3.amazonaws.com");
  });
  it("EU policy names only EU origins: no US host appears anywhere in the policy", () => {
    const csp = buildCsp("n", EU_TEST);
    expect(csp).not.toMatch(US_HOSTS);
    expect(dir(csp, "script-src")).toBe("script-src 'self' 'nonce-n' 'strict-dynamic' https://cdn.docuseal.eu");
    expect(dir(csp, "frame-src")).toBe("frame-src https://docuseal.eu");
    expect(dir(csp, "form-action")).toBe("form-action https://docuseal.eu");
    expect(dir(csp, "img-src")).toContain("https://docuseal-eu.s3.eu-west-1.amazonaws.com");
    expect(dir(csp, "style-src")).toBe("style-src 'self' 'unsafe-inline' https://cdn.docuseal.eu https://docuseal.eu");
    expect(dir(csp, "font-src")).toBe("font-src 'self' data: https://cdn.docuseal.eu https://docuseal.eu");
    expect(dir(csp, "connect-src")).toBe("connect-src 'self' https://cdn.docuseal.eu https://docuseal.eu");
    expect(csp).not.toMatch(/eideasy/);
    for (const other of ["script-src", "connect-src", "frame-src", "form-action", "style-src", "font-src"]) expect(dir(csp, other)).not.toContain("amazonaws");
  });
  it("no policy (unset, invalid or unverified region): no provider origin at all, frames and forms 'none'", () => {
    const csp = buildCsp("n", null);
    expect(csp).not.toMatch(/docuseal|amazonaws|https:/);
    expect(dir(csp, "frame-src")).toBe("frame-src 'none'");
    expect(dir(csp, "form-action")).toBe("form-action 'none'");
    expect(dir(csp, "script-src")).toBe("script-src 'self' 'nonce-n' 'strict-dynamic'");
    expect(dir(csp, "default-src")).toBe("default-src 'none'");
  });
  it("every policy keeps the strict baseline, with no wildcard and no unsafe-inline for scripts", () => {
    for (const p of [US_POLICY, EU_TEST, null]) {
      const csp = buildCsp("n", p);
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("upgrade-insecure-requests");
      expect(csp).not.toMatch(/\*/);
      expect(dir(csp, "script-src")).not.toContain("unsafe");
    }
  });
  it("the proxy uses the deployment's own region by default: no (or an invalid) region means no provider origin", () => {
    const saved = process.env.ESIGN_DOCUSEAL_REGION;
    try {
      delete process.env.ESIGN_DOCUSEAL_REGION;
      expect(securityHeaders("n")["Content-Security-Policy"]).not.toMatch(/docuseal/);
      process.env.ESIGN_DOCUSEAL_REGION = "eu";
      expect(securityHeaders("n")["Content-Security-Policy"]).toContain("frame-src https://docuseal.eu");
      expect(securityHeaders("n")["Content-Security-Policy"]).not.toMatch(/docuseal\.com/);
      process.env.ESIGN_DOCUSEAL_REGION = "us"; // not a region: fails closed
      expect(securityHeaders("n")["Content-Security-Policy"]).not.toMatch(/docuseal/);
      process.env.ESIGN_DOCUSEAL_REGION = "com";
      expect(securityHeaders("n")["Content-Security-Policy"]).toContain("https://docuseal.com");
    } finally {
      if (saved === undefined) delete process.env.ESIGN_DOCUSEAL_REGION;
      else process.env.ESIGN_DOCUSEAL_REGION = saved;
    }
  });
});

describe("proxy emits the region CSP on the real response", () => {
  it("sets the CSP header with the request's nonce, forwards x-nonce, and sets no cookie", () => {
    const saved = process.env.ESIGN_DOCUSEAL_REGION;
    try {
      process.env.ESIGN_DOCUSEAL_REGION = "com";
      const res = proxy(new NextRequest("https://sign.example.test/s/abc"));
      const csp = res.headers.get("content-security-policy") ?? "";
      const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1];
      expect(nonce).toBeTruthy();
      expect(csp).toContain("frame-src https://docuseal.com");
      expect(res.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
      expect(res.headers.get("set-cookie")).toBeNull();
      delete process.env.ESIGN_DOCUSEAL_REGION;
      const closed = proxy(new NextRequest("https://sign.example.test/s/abc")).headers.get("content-security-policy") ?? "";
      expect(closed).not.toMatch(/docuseal/);
      expect(closed).toContain("frame-src 'none'");
    } finally {
      if (saved === undefined) delete process.env.ESIGN_DOCUSEAL_REGION;
      else process.env.ESIGN_DOCUSEAL_REGION = saved;
    }
  });
});

describe("cookie and credential boundary is untouched", () => {
  it("the headers still carry no cookie, and the CSP has no Toolbox, Supabase or Vercel origin", () => {
    for (const p of [US_POLICY, EU_TEST, null]) {
      const h = securityHeaders("n", p);
      expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("set-cookie");
      expect(h["Content-Security-Policy"]).not.toMatch(/supabase|vercel|toolbox/i);
      expect(h["Cache-Control"]).toBe("no-store, max-age=0");
      expect(h["Referrer-Policy"]).toBe("no-referrer");
    }
  });
});

describe("allowedEmbedSrc", () => {
  const slug = "AbCdEf123456";
  it("accepts only the policy's own app origin and the /s/<slug> shape", () => {
    expect(allowedEmbedSrc(`https://docuseal.com/s/${slug}`, US_POLICY)).toBe(true);
    expect(allowedEmbedSrc(`https://docuseal.eu/s/${slug}`, EU_TEST)).toBe(true);
  });
  it("never crosses regions, and never without a policy", () => {
    expect(allowedEmbedSrc(`https://docuseal.eu/s/${slug}`, US_POLICY)).toBe(false);
    expect(allowedEmbedSrc(`https://docuseal.com/s/${slug}`, EU_TEST)).toBe(false);
    expect(allowedEmbedSrc(`https://docuseal.eu/s/${slug}`, null)).toBe(false);
  });
  it.each([
    "http://docuseal.eu/s/AbCdEf123456",
    "https://docuseal.eu.evil.example/s/AbCdEf123456",
    "https://evil.example/docuseal.eu/s/AbCdEf123456",
    "https://docuseal.eu@evil.example/s/AbCdEf123456",
    "https://user:pw@docuseal.eu/s/AbCdEf123456",
    "https://docuseal.eu:8443/s/AbCdEf123456",
    "https://docuseal.eu/s/AbCdEf123456?x=1",
    "https://docuseal.eu/s/AbCdEf123456#x",
    "https://docuseal.eu/s/short",
    "https://docuseal.eu/s/AbCdEf123456/extra",
    "https://docuseal.eu//s/AbCdEf123456",
    "https://DOCUSEAL.EU.evil.example/s/AbCdEf123456",
    "not a url",
  ])("refuses %s", (src) => {
    expect(allowedEmbedSrc(src, EU_TEST)).toBe(false);
  });
});
