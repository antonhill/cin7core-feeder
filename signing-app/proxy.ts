import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, policyFor, type RegionPolicy } from "./lib/embed-policy";
import { readRegion } from "./lib/env";

/**
 * Every response from the signing origin carries the SA-1 browser hardening, with a fresh CSP
 * nonce per request (Next applies it to its own scripts; the page applies it to the vendor
 * loader). This app sets no cookies anywhere.
 */
/** `policy` defaults to this deployment's explicit region; none (unset, invalid or unverified) gives a CSP with no provider origin. */
export function securityHeaders(nonce: string, policy: RegionPolicy | null = policyFor(readRegion())): Record<string, string> {
  return {
    "Content-Security-Policy": buildCsp(nonce, policy),
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store, max-age=0",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const headers = securityHeaders(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", headers["Content-Security-Policy"]);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
