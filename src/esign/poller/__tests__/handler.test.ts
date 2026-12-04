import { beforeEach, describe, expect, it } from "vitest";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { handleReconcile, RECONCILE_HEADERS, RECONCILE_PATH, signReconcile, type ReconcileHandlerDeps } from "@/esign/poller/handler";
import { REQ_HEADERS, signRequestForTest } from "@/esign/internal/protocol";

const KEY = Buffer.alloc(32, 3);
const APP_KEY = Buffer.alloc(32, 7);
const NOW = 1_796_000_000;
const ENV = { ESIGN_ENABLED: "true", ESIGN_RECONCILE_KEYS: `r1:${KEY.toString("base64url")}`, ESIGN_SIGNING_APP_KEYS: `k1:${APP_KEY.toString("base64url")}`, CRON_SECRET: "cron-secret-value" };
const counts = { examined: 2, expired: 1, staleClaims: 0, sendFailed: 0, transitioned: 1, lateFlagged: 0, retries: 0, timeouts: 0, archivedOrphans: 0, errors: 0, budgetExhausted: false, swept: true };

function signed(o: { key?: Buffer; kid?: string; ts?: number; body?: string; extra?: Record<string, string> } = {}) {
  const ts = String(o.ts ?? NOW);
  const nonce = randomBytes(16).toString("hex");
  const body = o.body ?? "";
  return new Request(`https://toolbox.test${RECONCILE_PATH}`, {
    method: "POST",
    body: body || undefined,
    headers: { [RECONCILE_HEADERS.keyId]: o.kid ?? "r1", [RECONCILE_HEADERS.timestamp]: ts, [RECONCILE_HEADERS.nonce]: nonce, [RECONCILE_HEADERS.signature]: signReconcile(o.key ?? KEY, ts, nonce, Buffer.from(body)), ...o.extra },
  });
}

describe("signed reconcile endpoint (§5.4)", () => {
  let calls: string[];
  const deps = (over: Partial<ReconcileHandlerDeps> & { replay?: boolean } = {}): ReconcileHandlerDeps => ({
    env: ENV,
    nowSeconds: () => NOW,
    insertNonce: async () => (calls.push("nonce"), !over.replay),
    run: async () => (calls.push("run"), counts),
    log: () => undefined,
    ...over,
  });
  beforeEach(() => {
    calls = [];
  });

  it("a correctly signed, empty POST runs ONE batch and returns counts only", async () => {
    const res = await handleReconcile(signed(), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(counts);
    expect(calls).toEqual(["nonce", "run"]);
  });

  it("the kill switch or a missing key list is a plain 404", async () => {
    expect((await handleReconcile(signed(), deps({ env: { ...ENV, ESIGN_ENABLED: undefined } }))).status).toBe(404);
    expect((await handleReconcile(signed(), deps({ env: { ESIGN_ENABLED: "true" } }))).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["unsigned", () => new Request(`https://toolbox.test${RECONCILE_PATH}`, { method: "POST" })],
    ["CRON_SECRET as a bearer (never accepted)", () => new Request(`https://toolbox.test${RECONCILE_PATH}`, { method: "POST", headers: { authorization: "Bearer cron-secret-value" } })],
    ["a valid signature plus a bearer header", () => signed({ extra: { authorization: "Bearer cron-secret-value" } })],
    ["the SIGNING-APP key and protocol (a different credential)", () => {
      const ts = String(NOW);
      const nonce = randomBytes(16).toString("hex");
      return new Request(`https://toolbox.test${RECONCILE_PATH}`, { method: "POST", headers: { [REQ_HEADERS.keyId]: "k1", [REQ_HEADERS.timestamp]: ts, [REQ_HEADERS.nonce]: nonce, [REQ_HEADERS.signature]: signRequestForTest(APP_KEY, "POST", RECONCILE_PATH, ts, nonce, new Uint8Array(0)) } });
    }],
    ["the signing-app key in the reconcile headers", () => signed({ key: APP_KEY, kid: "k1" })],
    ["a stale timestamp", () => signed({ ts: NOW - 61 })],
    ["a future timestamp", () => signed({ ts: NOW + 61 })],
    ["a non-empty body (no parameters can be passed)", () => signed({ body: '{"orgId":"x"}' })],
    ["a browser Origin", () => signed({ extra: { origin: "https://x.test" } })],
    ["a session cookie", () => signed({ extra: { cookie: "sb=1" } })],
    ["an unknown key id", () => signed({ kid: "r9" })],
    ["a chunked body", () => signed({ extra: { "transfer-encoding": "chunked" } })],
    ["the old unprefixed signing string", () => {
      const ts = String(NOW);
      const nonce = randomBytes(16).toString("hex");
      const legacy = createHmac("sha256", KEY).update(`POST\n${RECONCILE_PATH}\n${ts}\n${nonce}\n${createHash("sha256").update("").digest("hex")}`).digest("hex");
      return new Request(`https://toolbox.test${RECONCILE_PATH}`, { method: "POST", headers: { [RECONCILE_HEADERS.keyId]: "r1", [RECONCILE_HEADERS.timestamp]: ts, [RECONCILE_HEADERS.nonce]: nonce, [RECONCILE_HEADERS.signature]: legacy } });
    }],
  ])("refuses %s with 401 and no database write", async (_l, make) => {
    const res = await handleReconcile(make(), deps());
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("GET is 405", async () => {
    expect((await handleReconcile(new Request(`https://toolbox.test${RECONCILE_PATH}`), deps())).status).toBe(405);
  });

  it("a replayed nonce is refused and runs nothing", async () => {
    const res = await handleReconcile(signed(), deps({ replay: true }));
    expect(res.status).toBe(401);
    expect(calls).toEqual(["nonce"]);
  });
});
