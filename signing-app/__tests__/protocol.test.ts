import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RESP_HEADERS, requestSigningString, signRequest, verifyResponse } from "../lib/protocol";

const V = JSON.parse(readFileSync(join(__dirname, "protocol-vectors.json"), "utf8"));
const key = Buffer.from(V.keyBase64url, "base64url");
const resp = (ts: string, sig: string) => new Headers({ [RESP_HEADERS.timestamp]: ts, [RESP_HEADERS.signature]: sig });
const body = Buffer.from(V.responseBody, "utf8");

describe("signing-app protocol copy matches the shared vectors", () => {
  it("request signing string and signature", () => {
    const b = Buffer.from(V.requestBody, "utf8");
    expect(requestSigningString(V.method, V.path, V.timestamp, V.nonce, b)).toBe(V.requestSigningString);
    expect(signRequest(key, V.method, V.path, V.timestamp, V.nonce, b)).toBe(V.requestSignature);
  });

  it("accepts the vector response, bound to its request nonce, within the skew", () => {
    expect(verifyResponse(key, V.nonce, resp(V.responseTimestamp, V.responseSignature), body, Number(V.responseTimestamp))).toBe(true);
    expect(verifyResponse(key, V.nonce, resp(V.responseTimestamp, V.responseSignature), body, Number(V.responseTimestamp) + 60)).toBe(true);
  });

  it.each([
    ["another request's nonce", () => verifyResponse(key, "f".repeat(32), resp(V.responseTimestamp, V.responseSignature), body, Number(V.responseTimestamp))],
    ["stale", () => verifyResponse(key, V.nonce, resp(V.responseTimestamp, V.responseSignature), body, Number(V.responseTimestamp) + 61)],
    ["future-dated", () => verifyResponse(key, V.nonce, resp(V.responseTimestamp, V.responseSignature), body, Number(V.responseTimestamp) - 61)],
    ["tampered body", () => verifyResponse(key, V.nonce, resp(V.responseTimestamp, V.responseSignature), Buffer.from('{"ok":true}'), Number(V.responseTimestamp))],
    ["wrong key", () => verifyResponse(Buffer.alloc(32, 8), V.nonce, resp(V.responseTimestamp, V.responseSignature), body, Number(V.responseTimestamp))],
    ["unsigned", () => verifyResponse(key, V.nonce, new Headers(), body, Number(V.responseTimestamp))],
    ["a REQUEST signature presented as a response signature", () => verifyResponse(key, V.nonce, resp(V.timestamp, V.requestSignature), Buffer.from(V.requestBody), Number(V.timestamp))],
  ])("refuses %s", (_l, f) => {
    expect(f()).toBe(false);
  });
});
