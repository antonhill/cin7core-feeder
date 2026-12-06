// Scheduled caller for POST /api/esign/internal/reconcile (design record §5.4, O17; PR9).
// Signs exactly like src/esign/poller/handler.ts:
//   hex(HMAC-SHA256(key, "esign-reconcile-v1\nPOST\n<path>\n<ts>\n<nonce>\n<sha256(empty body)>"))
// Sends NO Origin, Cookie or Authorization header and an empty body. Prints counts only; exits
// non-zero on any non-200 (so the scheduler's failure notification is the alert) or on a missing
// setting. Never prints the key.
//
// Environment:
//   ESIGN_RECONCILE_URL      https origin of Toolbox (e.g. https://toolbox.example.com)
//   ESIGN_RECONCILE_KEY_ID   key id listed in Toolbox's ESIGN_RECONCILE_KEYS
//   ESIGN_RECONCILE_KEY      the base64url key (>= 32 bytes)
//   ESIGN_VERCEL_BYPASS      optional: Vercel protection-bypass token, ONLY for a protected Preview drill
import { createHash, createHmac, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

export const RECONCILE_PATH = "/api/esign/internal/reconcile";

export function signingString(ts, nonce) {
  const bodySha = createHash("sha256").update(new Uint8Array(0)).digest("hex");
  return `esign-reconcile-v1\nPOST\n${RECONCILE_PATH}\n${ts}\n${nonce}\n${bodySha}`;
}

export function buildRequest(env, nowSeconds = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString("hex")) {
  const base = env.ESIGN_RECONCILE_URL ?? "";
  let origin;
  try {
    const u = new URL(base);
    if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.username) throw new Error("x");
    origin = u.origin;
  } catch {
    throw new Error("ESIGN_RECONCILE_URL must be an https origin");
  }
  const keyId = env.ESIGN_RECONCILE_KEY_ID ?? "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(keyId)) throw new Error("ESIGN_RECONCILE_KEY_ID is missing or malformed");
  const raw = env.ESIGN_RECONCILE_KEY ?? "";
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error("ESIGN_RECONCILE_KEY is missing or malformed");
  const key = Buffer.from(raw, "base64url");
  if (key.length < 32) throw new Error("ESIGN_RECONCILE_KEY must be at least 32 bytes");
  const ts = String(nowSeconds);
  const signature = createHmac("sha256", key).update(signingString(ts, nonce), "utf8").digest("hex");
  const headers = { "x-esign-key-id": keyId, "x-esign-timestamp": ts, "x-esign-nonce": nonce, "x-esign-signature": signature };
  if (env.ESIGN_VERCEL_BYPASS) headers["x-vercel-protection-bypass"] = env.ESIGN_VERCEL_BYPASS;
  return { url: origin + RECONCILE_PATH, init: { method: "POST", headers, redirect: "manual" } };
}

async function main() {
  let req;
  try {
    req = buildRequest(process.env);
  } catch (e) {
    console.error(`esign reconcile: configuration error: ${e.message}`);
    process.exit(2);
  }
  const res = await fetch(req.url, req.init).catch((e) => {
    console.error(`esign reconcile: network error: ${e.name}`);
    process.exit(3);
  });
  if (res.status !== 200) {
    console.error(`esign reconcile: HTTP ${res.status}`);
    process.exit(1);
  }
  const counts = await res.json().catch(() => null);
  if (!counts || typeof counts !== "object") {
    console.error("esign reconcile: unreadable response");
    process.exit(1);
  }
  console.log(`esign reconcile: ${JSON.stringify(counts)}`);
  if (counts.skipped === "busy") process.exit(0);
  if (Number(counts.errors) > 0) process.exit(4); // surfaces poller errors as a failed run
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
