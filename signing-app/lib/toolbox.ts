// Server-side call to Toolbox's internal resolve operation (design record §5.2, SA-2). One
// configured https origin, no redirects, short timeout, bounded response; the response must be
// signed for this request's nonce, and its content must fit the embed policy.
import { readEnv, type SigningAppEnv } from "./env";
import { REQ_HEADERS, newNonce, signRequest, verifyResponse } from "./protocol";
import { allowedEmbedSrc, brandingCss, DESCRIPTOR_ATTRIBUTES, EMBED_ELEMENT, policyFor, type RegionPolicy } from "./embed-policy";

export const RESOLVE_PATH = "/api/esign/internal/resolve";
const TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const COLOUR = /^#[0-9A-Fa-f]{6}$/;

export type PageModel =
  | { kind: "sign"; orgName: string; primary: string; primaryText: string; scriptSrc: string; element: string; attributes: Record<string, string>; expiresAt: string }
  | { kind: "unavailable" | "quote_changed" | "retry_later" };

export interface ToolboxDeps {
  env?: SigningAppEnv | null;
  fetchImpl?: typeof fetch;
  nowSeconds?: () => number;
}

const UNAVAILABLE: PageModel = { kind: "unavailable" };
const RETRY: PageModel = { kind: "retry_later" };

/** Streams the body with a hard cap (a chunked response has no Content-Length to check). */
async function readBounded(res: Response): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > MAX_RESPONSE_BYTES) return null;
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/**
 * Validates the signed JSON from Toolbox into what the page may render, against ONE region policy
 * (this app's own explicit region). A descriptor for any other region, or with no verified policy,
 * is "unavailable". Exported for tests.
 */
export function toPageModel(json: unknown, policy: RegionPolicy | null): PageModel {
  if (!policy) return UNAVAILABLE;
  if (!json || typeof json !== "object") return UNAVAILABLE;
  const r = json as Record<string, unknown>;
  if (r.ok === false) {
    return r.code === "quote_changed" ? { kind: "quote_changed" } : r.code === "retry_later" ? RETRY : UNAVAILABLE;
  }
  if (r.ok !== true) return UNAVAILABLE;
  const b = r.branding as Record<string, unknown> | undefined;
  const e = r.embed as Record<string, unknown> | undefined;
  if (!b || !e || typeof r.expiresAt !== "string" || Number.isNaN(Date.parse(r.expiresAt))) return UNAVAILABLE;
  if (typeof b.orgName !== "string" || b.orgName.length > 120 || typeof b.primary !== "string" || !COLOUR.test(b.primary) || typeof b.primaryText !== "string" || !COLOUR.test(b.primaryText)) return UNAVAILABLE;
  if (e.scriptSrc !== policy.scriptSrc || e.element !== EMBED_ELEMENT) return UNAVAILABLE;
  const attrs = e.attributes as Record<string, unknown> | undefined;
  if (!attrs || typeof attrs !== "object") return UNAVAILABLE;
  // Only the expected attributes may be present, and only data-src is taken from Toolbox.
  for (const k of Object.keys(attrs)) if (!DESCRIPTOR_ATTRIBUTES.has(k)) return UNAVAILABLE;
  const src = attrs["data-src"];
  if (typeof src !== "string" || !allowedEmbedSrc(src, policy)) return UNAVAILABLE;
  // data-host is never taken from Toolbox: it may only repeat this region's own policy value, and
  // a region whose policy has no host attribute refuses a descriptor that carries one.
  if (attrs["data-host"] !== undefined && attrs["data-host"] !== policy.hostAttribute) return UNAVAILABLE;
  if (attrs["data-with-title"] !== undefined && attrs["data-with-title"] !== "false") return UNAVAILABLE;
  const css = brandingCss(b.primary, b.primaryText);
  // The incoming CSS must be exactly what the fixed template gives for these tokens.
  if (attrs["data-custom-css"] !== undefined && attrs["data-custom-css"] !== css) return UNAVAILABLE;
  // Render the parsed, normalised URL (lower-case host, default port dropped), never the raw string.
  const attributes: Record<string, string> = { "data-src": new URL(src).href, "data-custom-css": css, "data-with-title": "false" };
  if (policy.hostAttribute) attributes["data-host"] = policy.hostAttribute;
  return { kind: "sign", orgName: b.orgName, primary: b.primary, primaryText: b.primaryText, scriptSrc: policy.scriptSrc, element: EMBED_ELEMENT, attributes, expiresAt: r.expiresAt };
}

export async function resolveForPage(token: string, clientIp: string, userAgent: string, deps: ToolboxDeps = {}): Promise<PageModel> {
  const env = deps.env === undefined ? readEnv() : deps.env;
  if (!env) return UNAVAILABLE;
  // No verified policy for this app's region (for example EU before its origins are verified):
  // refuse before anything is sent to Toolbox or the provider.
  const policy = policyFor(env.region);
  if (!policy) return UNAVAILABLE;
  // A token that cannot be ours is never sent anywhere.
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return UNAVAILABLE;
  const now = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const body = Buffer.from(JSON.stringify({ token, clientIp: clientIp.slice(0, 64) || "unknown", userAgent: userAgent.slice(0, 512) }), "utf8");
  const ts = String(now());
  const nonce = newNonce();
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${env.toolboxOrigin}${RESOLVE_PATH}`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        [REQ_HEADERS.keyId]: env.keyId,
        [REQ_HEADERS.timestamp]: ts,
        [REQ_HEADERS.nonce]: nonce,
        [REQ_HEADERS.signature]: signRequest(env.key, "POST", RESOLVE_PATH, ts, nonce, body),
        // O12: passes Vercel deployment protection only; Toolbox still requires the SA-2 signature.
        // Never the cookie variant (no x-vercel-set-bypass-cookie), so nothing is stored anywhere.
        ...(env.toolboxBypass ? { "x-vercel-protection-bypass": env.toolboxBypass } : {}),
      },
      body,
    });
  } catch {
    return RETRY; // network, timeout or a redirect: Toolbox unreachable, not a verdict on the link
  }
  if (res.status !== 200) return res.status >= 500 ? RETRY : UNAVAILABLE;
  const bytes = await readBounded(res).catch(() => null);
  if (!bytes || !verifyResponse(env.key, nonce, res.headers, bytes, now())) return UNAVAILABLE;
  try {
    return toPageModel(JSON.parse(Buffer.from(bytes).toString("utf8")), policy);
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * Vercel overwrites x-real-ip / x-forwarded-for, so they are trustworthy ONLY when this app is
 * served directly by Vercel (never behind another proxy). Used only as a rate-limit subject.
 */
export function clientIpFrom(h: Headers): string {
  const real = h.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 64);
  return (h.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 64) || "unknown";
}
