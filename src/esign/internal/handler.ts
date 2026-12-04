import "server-only";
// The internal resolve endpoint's request handling (design record §9.2a SA-1..SA-5), separated
// from the route file so every refusal path is unit-testable with injected I/O.
//
// Order: kill switch -> no browser/session/bearer headers -> bounded body -> signature + skew
// (no I/O) -> nonce insert (only after the signature verifies) -> strict input schema -> resolve.
// Unauthenticated traffic gets 401 with no body and causes no database write.
import { z } from "zod";
import { parseKeys, RESP_HEADERS, sha256Hex, signResponse, verifyRequest } from "@/esign/internal/protocol";
import { UNAVAILABLE, type ResolveInput, type ResolveResult } from "@/esign/internal/resolve";

export const RESOLVE_PATH = "/api/esign/internal/resolve";
export const MAX_BODY_BYTES = 4096;

const inputSchema = z
  .object({
    token: z.string().min(1).max(128),
    clientIp: z.string().min(1).max(64),
    userAgent: z.string().max(512),
  })
  .strict();

export interface HandlerDeps {
  env: Record<string, string | undefined>;
  nowSeconds(): number;
  /** Inserts (keyId, nonce); false when it already exists (replay). */
  insertNonce(keyId: string, nonce: string): Promise<boolean>;
  resolve(input: ResolveInput, keyId: string): Promise<ResolveResult>;
  log(fields: Record<string, string>): void;
}

const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex" };
const unauthorized = () => new Response(null, { status: 401, headers: NO_STORE });
const notFound = () => new Response(null, { status: 404, headers: NO_STORE });

async function readBounded(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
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

export async function handleResolve(req: Request, deps: HandlerDeps): Promise<Response> {
  if (deps.env.ESIGN_ENABLED !== "true") return notFound();
  const keys = parseKeys(deps.env.ESIGN_SIGNING_APP_KEYS);
  if (keys.size === 0) return notFound();
  if (req.method !== "POST") return unauthorized();
  // Server-to-server only: a browser always sends Origin on POST; no Toolbox session cookie and no
  // bearer credential (CRON_SECRET, reconcile secret) is ever accepted here.
  if (req.headers.has("origin") || req.headers.has("cookie") || req.headers.has("authorization")) return unauthorized();

  const body = await readBounded(req, MAX_BODY_BYTES);
  if (!body) return unauthorized();
  const v = verifyRequest({ method: "POST", path: RESOLVE_PATH, headers: req.headers, body, keys, nowSeconds: deps.nowSeconds() });
  if (!v.ok) return unauthorized();
  if (!(await deps.insertNonce(v.keyId, v.nonce))) return unauthorized();

  let result: ResolveResult;
  let parsed: ResolveInput | null = null;
  try {
    const json: unknown = JSON.parse(Buffer.from(body).toString("utf8"));
    const p = inputSchema.safeParse(json);
    parsed = p.success ? p.data : null;
  } catch {
    parsed = null;
  }
  if (!parsed) {
    result = UNAVAILABLE;
  } else {
    try {
      result = await deps.resolve(parsed, v.keyId);
    } catch (e) {
      // Only a fixed "esign resolve <what> failed: <code>" message (repo.ts) is logged as-is;
      // anything else is logged by error class only, never its text, input or tokens.
      const m = e instanceof Error ? /^esign resolve [a-z ]+ failed: [A-Za-z0-9_]+$/.exec(e.message)?.[0] : undefined;
      deps.log({ keyId: v.keyId, error: m ?? (e instanceof Error ? e.name : "unknown") });
      result = UNAVAILABLE;
    }
  }
  // SA-5: the token's hash prefix, the outcome and the key id only.
  deps.log({
    keyId: v.keyId,
    outcome: result.ok ? "ok" : result.code,
    token: parsed ? sha256Hex(parsed.token).slice(0, 12) : "-",
  });

  const out = Buffer.from(JSON.stringify(result), "utf8");
  const key = keys.get(v.keyId) as Buffer;
  const s = signResponse(key, v.nonce, out, deps.nowSeconds());
  return new Response(out, {
    status: 200,
    headers: { ...NO_STORE, "content-type": "application/json", [RESP_HEADERS.timestamp]: s.timestamp, [RESP_HEADERS.signature]: s.signature },
  });
}
