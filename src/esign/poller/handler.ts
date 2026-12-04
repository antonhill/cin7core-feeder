import "server-only";
// POST /api/esign/internal/reconcile (design record §5.4). Dedicated, signed, parameterless.
//   Credential: ESIGN_RECONCILE_KEYS ("kid:key[,kid2:key2]", >= 32 bytes each). CRON_SECRET and
//   the signing-app key are never accepted (different variable, headers and signing string).
//   Signature: hex(HMAC-SHA256(key, "esign-reconcile-v1\nPOST\n<path>\n<ts>\n<nonce>\n<sha256(body)>")),
//   body EMPTY. The prefix separates this domain from the signing-app protocol ("esign-req-v1").
//   +-60 s skew, constant-time compare, nonce stored only after the signature verifies.
//   Scope: one bounded batch; the caller can name nothing; the response is counts only.
// Under api/esign/internal/, so excluded from the session middleware (PR5); this handler is the
// whole authentication.
import { createHash, createHmac } from "node:crypto";
import { hexEqual, parseKeys, SKEW_SECONDS } from "@/esign/internal/protocol";
import type { PollerCounts } from "@/esign/poller/engine";

export const RECONCILE_PATH = "/api/esign/internal/reconcile";
export const RECONCILE_HEADERS = { keyId: "x-esign-key-id", timestamp: "x-esign-timestamp", nonce: "x-esign-nonce", signature: "x-esign-signature" } as const;

export function reconcileSigningString(path: string, ts: string, nonce: string, body: Uint8Array): string {
  return `esign-reconcile-v1\nPOST\n${path}\n${ts}\n${nonce}\n${createHash("sha256").update(body).digest("hex")}`;
}
export const signReconcile = (key: Uint8Array, ts: string, nonce: string, body: Uint8Array = new Uint8Array(0)) =>
  createHmac("sha256", key).update(reconcileSigningString(RECONCILE_PATH, ts, nonce, body), "utf8").digest("hex");

export interface ReconcileHandlerDeps {
  env: Record<string, string | undefined>;
  nowSeconds(): number;
  insertNonce(keyId: string, nonce: string): Promise<boolean>;
  run(): Promise<PollerCounts>;
  log(fields: Record<string, string>): void;
}

const empty = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

export async function handleReconcile(req: Request, deps: ReconcileHandlerDeps): Promise<Response> {
  if (deps.env.ESIGN_ENABLED !== "true") return empty(404);
  const keys = parseKeys(deps.env.ESIGN_RECONCILE_KEYS);
  if (keys.size === 0) return empty(404);
  if (req.method !== "POST") return empty(405);
  if (req.headers.has("origin") || req.headers.has("cookie") || req.headers.has("authorization")) return empty(401);
  // Header shapes, skew and signature are checked BEFORE the body is read; the body must be empty.
  if (req.headers.has("transfer-encoding")) return empty(401);
  const declared = req.headers.get("content-length");
  if (declared !== null && declared !== "0") return empty(401);
  const keyId = req.headers.get(RECONCILE_HEADERS.keyId) ?? "";
  const ts = req.headers.get(RECONCILE_HEADERS.timestamp) ?? "";
  const nonce = req.headers.get(RECONCILE_HEADERS.nonce) ?? "";
  const sig = req.headers.get(RECONCILE_HEADERS.signature) ?? "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(keyId) || !/^[0-9]{10}$/.test(ts) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(sig)) return empty(401);
  if (Math.abs(deps.nowSeconds() - Number(ts)) > SKEW_SECONDS) return empty(401);
  const key = keys.get(keyId);
  if (!key) return empty(401);
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.byteLength !== 0 || !hexEqual(signReconcile(key, ts, nonce, body), sig)) return empty(401);
  if (!(await deps.insertNonce(keyId, nonce))) return empty(401);

  const counts = await deps.run();
  deps.log({ keyId, ...Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, String(v)])) });
  return new Response(JSON.stringify(counts), { status: 200, headers: { "cache-control": "no-store", "content-type": "application/json" } });
}
