import "server-only";
// Signing-app <-> Toolbox internal API protocol (design record §9.2a, SA-2 and SA-3). Pure crypto.
// The signing app carries its own copy (signing-app/lib/protocol.ts: it must not import Toolbox
// code, SA-1); both are pinned to the same test vectors (signing-app/__tests__/protocol-vectors.json).
//
// Request:  X-Esign-App-Signature = hex(HMAC-SHA256(key, "esign-req-v1\n<METHOD>\n<path>\n<ts>\n<nonce>\n<hex sha256(body)>"))
// Response: X-Esign-App-Response-Signature = hex(HMAC-SHA256(key, "esign-resp-v1\n<request nonce>\n<ts>\n<hex sha256(body)>"))
// The two prefixes separate the domains, so a response signature is never a valid request signature.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const REQ_HEADERS = {
  keyId: "x-esign-app-key-id",
  timestamp: "x-esign-app-timestamp",
  nonce: "x-esign-app-nonce",
  signature: "x-esign-app-signature",
} as const;
export const RESP_HEADERS = { timestamp: "x-esign-app-response-timestamp", signature: "x-esign-app-response-signature" } as const;

/** Allowed clock skew either way (SA-3). Nonces live 10 minutes, longer than the window. */
export const SKEW_SECONDS = 60;
/** Minimum key length (SA-2: at least 32 random bytes). */
export const MIN_KEY_BYTES = 32;

const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NONCE = /^[0-9a-f]{32}$/; // 128-bit, lower-case hex
const TIMESTAMP = /^[0-9]{10}$/; // unix seconds
const HEX64 = /^[0-9a-f]{64}$/;

export const sha256Hex = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
const hmacHex = (key: Uint8Array, s: string): string => createHmac("sha256", key).update(s, "utf8").digest("hex");

export function requestSigningString(method: string, path: string, ts: string, nonce: string, body: Uint8Array): string {
  return `esign-req-v1\n${method}\n${path}\n${ts}\n${nonce}\n${sha256Hex(body)}`;
}
export function responseSigningString(requestNonce: string, ts: string, body: Uint8Array): string {
  return `esign-resp-v1\n${requestNonce}\n${ts}\n${sha256Hex(body)}`;
}

/** Constant-time comparison of two lower-case hex digests of the expected length. */
export function hexEqual(a: string, b: string): boolean {
  if (!HEX64.test(a) || !HEX64.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/**
 * ESIGN_SIGNING_APP_KEYS = "kid:<base64url key>[,kid2:<key>]" (two live keys during rotation).
 * Malformed entries and keys shorter than 32 bytes are dropped, so a bad config fails closed.
 */
export function parseKeys(raw: string | undefined): ReadonlyMap<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const part of (raw ?? "").split(",")) {
    const i = part.indexOf(":");
    if (i < 1) continue;
    const kid = part.slice(0, i).trim();
    const b64 = part.slice(i + 1).trim();
    if (!KEY_ID.test(kid) || !/^[A-Za-z0-9_-]+$/.test(b64)) continue;
    const key = Buffer.from(b64, "base64url");
    if (key.length >= MIN_KEY_BYTES) out.set(kid, key);
  }
  return out;
}

export type RequestVerification = { ok: true; keyId: string; nonce: string } | { ok: false };

/** SA-2/SA-3 checks that need no database: header shapes, skew, key, signature over the exact bytes. */
export function verifyRequest(input: {
  method: string;
  path: string;
  headers: Headers;
  body: Uint8Array;
  keys: ReadonlyMap<string, Buffer>;
  nowSeconds: number;
}): RequestVerification {
  const h = input.headers;
  const keyId = h.get(REQ_HEADERS.keyId) ?? "";
  const ts = h.get(REQ_HEADERS.timestamp) ?? "";
  const nonce = h.get(REQ_HEADERS.nonce) ?? "";
  const sig = h.get(REQ_HEADERS.signature) ?? "";
  if (!KEY_ID.test(keyId) || !TIMESTAMP.test(ts) || !NONCE.test(nonce) || !HEX64.test(sig)) return { ok: false };
  if (Math.abs(input.nowSeconds - Number(ts)) > SKEW_SECONDS) return { ok: false };
  const key = input.keys.get(keyId);
  if (!key) return { ok: false };
  const expected = hmacHex(key, requestSigningString(input.method, input.path, ts, nonce, input.body));
  return hexEqual(expected, sig) ? { ok: true, keyId, nonce } : { ok: false };
}

export function signResponse(key: Uint8Array, requestNonce: string, body: Uint8Array, nowSeconds: number): { timestamp: string; signature: string } {
  const timestamp = String(Math.floor(nowSeconds));
  return { timestamp, signature: hmacHex(key, responseSigningString(requestNonce, timestamp, body)) };
}

/** For tests and the vector file only: what the signing app computes. */
export function signRequestForTest(key: Uint8Array, method: string, path: string, ts: string, nonce: string, body: Uint8Array): string {
  return hmacHex(key, requestSigningString(method, path, ts, nonce, body));
}
