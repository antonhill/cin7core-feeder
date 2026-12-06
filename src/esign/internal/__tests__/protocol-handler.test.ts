import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseKeys, requestSigningString, signRequestForTest, verifyRequest, REQ_HEADERS } from "@/esign/internal/protocol";
import { handleResolve, MAX_BODY_BYTES, RESOLVE_PATH, type HandlerDeps } from "@/esign/internal/handler";
import type { ResolveResult } from "@/esign/internal/resolve";
// The signing app's OWN protocol copy: this is a real cross-implementation test (SA-2).
import { newNonce, signRequest, verifyResponse } from "../../../../signing-app/lib/protocol";

const V = JSON.parse(readFileSync(join(__dirname, "../../../../signing-app/__tests__/protocol-vectors.json"), "utf8"));
const KEY = Buffer.alloc(32, 7);
const OTHER = Buffer.alloc(32, 8);
const NOW = 1_796_000_000;
const ENV = { ESIGN_ENABLED: "true", ESIGN_SIGNING_APP_KEYS: `k1:${KEY.toString("base64url")}` };
const TOKEN = "Q".repeat(43);

describe("Toolbox protocol matches the shared vectors", () => {
  it("request signing string, signature, and verification", () => {
    const body = Buffer.from(V.requestBody, "utf8");
    expect(requestSigningString(V.method, V.path, V.timestamp, V.nonce, body)).toBe(V.requestSigningString);
    expect(signRequestForTest(Buffer.from(V.keyBase64url, "base64url"), V.method, V.path, V.timestamp, V.nonce, body)).toBe(V.requestSignature);
    const headers = new Headers({ [REQ_HEADERS.keyId]: "v", [REQ_HEADERS.timestamp]: V.timestamp, [REQ_HEADERS.nonce]: V.nonce, [REQ_HEADERS.signature]: V.requestSignature });
    expect(verifyRequest({ method: "POST", path: V.path, headers, body, keys: parseKeys(`v:${V.keyBase64url}`), nowSeconds: Number(V.timestamp) })).toEqual({ ok: true, keyId: "v", nonce: V.nonce });
  });

  it("parseKeys drops malformed and short keys (fails closed) and supports two live keys", () => {
    expect(parseKeys(undefined).size).toBe(0);
    expect(parseKeys(`k1:${Buffer.alloc(31).toString("base64url")}`).size).toBe(0);
    expect(parseKeys(`bad id:${KEY.toString("base64url")}`).size).toBe(0);
    expect([...parseKeys(`a:${KEY.toString("base64url")}, b:${OTHER.toString("base64url")}`).keys()]).toEqual(["a", "b"]);
  });
});

type Call = { insert: string[]; resolved: unknown[]; logs: Record<string, string>[] };
function deps(over: Partial<HandlerDeps> & { replay?: boolean; result?: ResolveResult; resolveThrows?: boolean } = {}, calls: Call = { insert: [], resolved: [], logs: [] }): HandlerDeps {
  return {
    env: ENV,
    nowSeconds: () => NOW,
    insertNonce: async (k, n) => (calls.insert.push(`${k}:${n}`), !over.replay),
    resolve: async (input) => {
      calls.resolved.push(input);
      if (over.resolveThrows) throw new Error("esign resolve token read failed: 08006");
      return over.result ?? { ok: false, code: "unavailable" };
    },
    log: (f) => void calls.logs.push(f),
    ...over,
  };
}

function signed(body: string | Buffer, o: { key?: Buffer; keyId?: string; ts?: number; nonce?: string; path?: string; extra?: Record<string, string>; tamper?: boolean } = {}) {
  const b = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const ts = String(o.ts ?? NOW);
  const nonce = o.nonce ?? newNonce();
  const sig = signRequest(o.key ?? KEY, "POST", o.path ?? RESOLVE_PATH, ts, nonce, b);
  const sent = o.tamper ? Buffer.from(b.toString("utf8").replace("Q", "R"), "utf8") : b;
  return {
    nonce,
    req: new Request(`https://toolbox.test${RESOLVE_PATH}`, {
      method: "POST",
      body: new Uint8Array(sent),
      headers: { "content-type": "application/json", [REQ_HEADERS.keyId]: o.keyId ?? "k1", [REQ_HEADERS.timestamp]: ts, [REQ_HEADERS.nonce]: nonce, [REQ_HEADERS.signature]: sig, ...o.extra },
    }),
  };
}
const goodBody = JSON.stringify({ token: TOKEN, clientIp: "203.0.113.9", userAgent: "ua" });

describe("internal resolve handler (SA-6 refusal list)", () => {
  let calls: Call;
  beforeEach(() => {
    calls = { insert: [], resolved: [], logs: [] };
  });

  it("a correctly signed request is resolved and the response verifies with the signing app's own code", async () => {
    const { req, nonce } = signed(goodBody);
    const res = await handleResolve(req, deps({ result: { ok: false, code: "retry_later" } }, calls));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(verifyResponse(KEY, nonce, res.headers, bytes, NOW)).toBe(true);
    expect(verifyResponse(KEY, newNonce(), res.headers, bytes, NOW)).toBe(false);
    expect(JSON.parse(Buffer.from(bytes).toString())).toEqual({ ok: false, code: "retry_later" });
    expect(calls.resolved).toEqual([{ token: TOKEN, clientIp: "203.0.113.9", userAgent: "ua" }]);
    expect(JSON.stringify(calls.logs)).not.toContain(TOKEN);
    expect(calls.logs[0]).toMatchObject({ keyId: "k1", outcome: "retry_later" });
  });

  it("the kill switch and a missing key configuration are a plain 404", async () => {
    expect((await handleResolve(signed(goodBody).req, deps({ env: { ...ENV, ESIGN_ENABLED: "false" } }, calls))).status).toBe(404);
    expect((await handleResolve(signed(goodBody).req, deps({ env: { ESIGN_ENABLED: "true" } }, calls))).status).toBe(404);
    expect(calls.insert).toEqual([]);
  });

  it.each([
    ["unsigned", () => new Request(`https://toolbox.test${RESOLVE_PATH}`, { method: "POST", body: goodBody })],
    ["stale (61 s old)", () => signed(goodBody, { ts: NOW - 61 }).req],
    ["future-dated (61 s ahead)", () => signed(goodBody, { ts: NOW + 61 }).req],
    ["unknown key id", () => signed(goodBody, { keyId: "k2" }).req],
    ["wrong key", () => signed(goodBody, { key: OTHER }).req],
    ["signed for another path", () => signed(goodBody, { path: "/api/esign/reconcile" }).req],
    ["tampered body", () => signed(goodBody, { tamper: true }).req],
    ["a browser request (Origin header)", () => signed(goodBody, { extra: { origin: "https://sign.example.test" } }).req],
    ["a Toolbox session cookie", () => signed(goodBody, { extra: { cookie: "sb-x-auth-token=abc" } }).req],
    ["a CRON_SECRET-style bearer", () => signed(goodBody, { extra: { authorization: "Bearer cron-secret" } }).req],
    ["a request signed with an ESIGN_RECONCILE_SECRET-style key (not a signing-app key)", () => signed(goodBody, { key: Buffer.alloc(32, 0x52), keyId: "reconcile-k1" }).req],
    ["reconcile-route headers instead of signing-app headers", () => new Request(`https://toolbox.test${RESOLVE_PATH}`, { method: "POST", body: goodBody, headers: { "x-esign-key-id": "k1", "x-esign-timestamp": String(NOW), "x-esign-nonce": "a".repeat(32), "x-esign-signature": "b".repeat(64) } })],
    ["an over-long body", () => signed("x".repeat(MAX_BODY_BYTES + 1)).req],
  ])("refuses %s with 401, no body and no database write", async (_l, make) => {
    const res = await handleResolve(make(), deps({}, calls));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(calls.insert).toEqual([]);
    expect(calls.resolved).toEqual([]);
  });

  it("a replayed nonce is refused (the nonce is stored only after the signature verifies)", async () => {
    const res = await handleResolve(signed(goodBody).req, deps({ replay: true }, calls));
    expect(res.status).toBe(401);
    expect(calls.insert).toHaveLength(1);
    expect(calls.resolved).toEqual([]);
  });

  it.each([
    ["an unknown field (a caller-named id)", JSON.stringify({ token: TOKEN, clientIp: "ip", userAgent: "ua", requestId: "x" })],
    ["a missing field", JSON.stringify({ token: TOKEN })],
    ["not JSON", "token=abc"],
  ])("a signed request with %s gets the signed uniform refusal and resolves nothing", async (_l, body) => {
    const { req, nonce } = signed(body);
    const res = await handleResolve(req, deps({}, calls));
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(verifyResponse(KEY, nonce, res.headers, bytes, NOW)).toBe(true);
    expect(JSON.parse(Buffer.from(bytes).toString())).toEqual({ ok: false, code: "unavailable" });
    expect(calls.resolved).toEqual([]);
  });

  it("an unexpected resolve error is the uniform refusal, not a 500, and is logged without input", async () => {
    const { req } = signed(goodBody);
    const res = await handleResolve(req, deps({ resolveThrows: true }, calls));
    expect(JSON.parse(await res.text())).toEqual({ ok: false, code: "unavailable" });
    expect(calls.logs[0]).toEqual({ keyId: "k1", error: "esign resolve token read failed: 08006" });
    expect(JSON.stringify(calls.logs)).not.toContain(TOKEN);
  });

  it("the signing app builds exactly the adapter's branding CSS (it never copies CSS from a descriptor)", async () => {
    const { brandingCss: adapterCss } = await import("@/esign/docuseal/adapter");
    const { brandingCss: appCss } = await import("../../../../signing-app/lib/embed-policy");
    for (const [p, t] of [["#0A7D4F", "#FFFFFF"], ["#123abc", "#000000"]]) expect(appCss(p, t)).toBe(adapterCss({ primary: p, primaryText: t }));
  });
});
