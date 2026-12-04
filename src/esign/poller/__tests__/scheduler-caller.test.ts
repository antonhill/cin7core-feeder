import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { handleReconcile, type ReconcileHandlerDeps } from "@/esign/poller/handler";

// PR9: the scheduled caller (scripts/esign-reconcile-call.mjs) signs exactly what the route verifies.
type Caller = { buildRequest(env: Record<string, string | undefined>, now?: number, nonce?: string): { url: string; init: { method: string; headers: Record<string, string> } } };
const load = async () => (await import("../../../../scripts/esign-reconcile-call.mjs")) as unknown as Caller;

const KEY = randomBytes(32).toString("base64url"); // synthetic, generated per run
const NOW = 1_800_000_000;
const callerEnv = { ESIGN_RECONCILE_URL: "https://toolbox.example.test", ESIGN_RECONCILE_KEY_ID: "sched1", ESIGN_RECONCILE_KEY: KEY };

function deps(nonces = new Set<string>(), env: Record<string, string | undefined> = { ESIGN_ENABLED: "true", ESIGN_RECONCILE_KEYS: `sched1:${KEY}` }) {
  const ran: number[] = [];
  const d: ReconcileHandlerDeps = {
    env,
    nowSeconds: () => NOW,
    insertNonce: async (k, n) => (nonces.has(`${k}:${n}`) ? false : (nonces.add(`${k}:${n}`), true)),
    run: async () => (ran.push(1), { examined: 0, expired: 0, staleClaims: 0, sendFailed: 0, transitioned: 0, lateFlagged: 0, retries: 0, timeouts: 0, archivedOrphans: 0, errors: 0, budgetExhausted: false, swept: false }),
    log: () => undefined,
  };
  return { d, ran };
}
const toRequest = (r: { url: string; init: { method: string; headers: Record<string, string> } }) => new Request(r.url, { method: r.init.method, headers: r.init.headers });

describe("scheduled reconcile caller (O17)", () => {
  it("its signed request is accepted by the real handler and runs one batch", async () => {
    const { buildRequest } = await load();
    const { d, ran } = deps();
    const res = await handleReconcile(toRequest(buildRequest(callerEnv, NOW)), d);
    expect(res.status).toBe(200);
    expect(ran).toHaveLength(1);
  });

  it("sends no Origin, Cookie or Authorization and targets only the reconcile path", async () => {
    const { buildRequest } = await load();
    const r = buildRequest(callerEnv, NOW);
    expect(r.url).toBe("https://toolbox.example.test/api/esign/internal/reconcile");
    expect(Object.keys(r.init.headers).map((h) => h.toLowerCase())).not.toEqual(expect.arrayContaining(["origin"]));
    expect(Object.keys(r.init.headers)).not.toContain("authorization");
    expect(Object.keys(r.init.headers)).not.toContain("x-vercel-protection-bypass");
  });

  it("a replayed request (same nonce) and a stale one are refused", async () => {
    const { buildRequest } = await load();
    const nonces = new Set<string>();
    const req = buildRequest(callerEnv, NOW, "a".repeat(32));
    expect((await handleReconcile(toRequest(req), deps(nonces).d)).status).toBe(200);
    expect((await handleReconcile(toRequest(req), deps(nonces).d)).status).toBe(401);
    expect((await handleReconcile(toRequest(buildRequest(callerEnv, NOW - 61)), deps().d)).status).toBe(401);
  });

  it("a wrong key or key id is refused; the route is 404 when disabled or unconfigured", async () => {
    const { buildRequest } = await load();
    const wrong = buildRequest({ ...callerEnv, ESIGN_RECONCILE_KEY: randomBytes(32).toString("base64url") }, NOW);
    expect((await handleReconcile(toRequest(wrong), deps().d)).status).toBe(401);
    expect((await handleReconcile(toRequest(buildRequest({ ...callerEnv, ESIGN_RECONCILE_KEY_ID: "other" }, NOW)), deps().d)).status).toBe(401);
    expect((await handleReconcile(toRequest(buildRequest(callerEnv, NOW)), deps(new Set(), { ESIGN_RECONCILE_KEYS: `sched1:${KEY}` }).d)).status).toBe(404);
    expect((await handleReconcile(toRequest(buildRequest(callerEnv, NOW)), deps(new Set(), { ESIGN_ENABLED: "true" }).d)).status).toBe(404);
  });

  it("refuses to run with missing or weak settings (fails before any network call)", async () => {
    const { buildRequest } = await load();
    expect(() => buildRequest({ ...callerEnv, ESIGN_RECONCILE_URL: "http://toolbox.example.test" })).toThrow(/https origin/);
    expect(() => buildRequest({ ...callerEnv, ESIGN_RECONCILE_URL: undefined })).toThrow(/https origin/);
    expect(() => buildRequest({ ...callerEnv, ESIGN_RECONCILE_KEY: undefined })).toThrow(/KEY/);
    expect(() => buildRequest({ ...callerEnv, ESIGN_RECONCILE_KEY: randomBytes(16).toString("base64url") })).toThrow(/32 bytes/);
    expect(() => buildRequest({ ...callerEnv, ESIGN_RECONCILE_KEY_ID: "bad id" })).toThrow(/KEY_ID/);
  });
});
