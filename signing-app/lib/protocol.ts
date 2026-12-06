// Signing-app copy of the internal API protocol (design record §9.2a SA-2). Deliberately NOT
// imported from Toolbox (SA-1: no Toolbox code paths). Pinned to the same vectors as Toolbox's
// src/esign/internal/protocol.ts by __tests__/protocol-vectors.json.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const REQ_HEADERS = {
  keyId: "x-esign-app-key-id",
  timestamp: "x-esign-app-timestamp",
  nonce: "x-esign-app-nonce",
  signature: "x-esign-app-signature",
} as const;
export const RESP_HEADERS = { timestamp: "x-esign-app-response-timestamp", signature: "x-esign-app-response-signature" } as const;
export const SKEW_SECONDS = 60;

const HEX64 = /^[0-9a-f]{64}$/;
export const sha256Hex = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
const hmacHex = (key: Uint8Array, s: string): string => createHmac("sha256", key).update(s, "utf8").digest("hex");

export const requestSigningString = (method: string, path: string, ts: string, nonce: string, body: Uint8Array) =>
  `esign-req-v1\n${method}\n${path}\n${ts}\n${nonce}\n${sha256Hex(body)}`;
export const responseSigningString = (requestNonce: string, ts: string, body: Uint8Array) => `esign-resp-v1\n${requestNonce}\n${ts}\n${sha256Hex(body)}`;

export const newNonce = (): string => randomBytes(16).toString("hex");

export function signRequest(key: Uint8Array, method: string, path: string, ts: string, nonce: string, body: Uint8Array): string {
  return hmacHex(key, requestSigningString(method, path, ts, nonce, body));
}

/** The response must be signed for THIS request's nonce, within the skew window. */
export function verifyResponse(key: Uint8Array, requestNonce: string, headers: Headers, body: Uint8Array, nowSeconds: number): boolean {
  const ts = headers.get(RESP_HEADERS.timestamp) ?? "";
  const sig = headers.get(RESP_HEADERS.signature) ?? "";
  if (!/^[0-9]{10}$/.test(ts) || !HEX64.test(sig)) return false;
  if (Math.abs(nowSeconds - Number(ts)) > SKEW_SECONDS) return false;
  const expected = hmacHex(key, responseSigningString(requestNonce, ts, body));
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sig, "hex"));
}
