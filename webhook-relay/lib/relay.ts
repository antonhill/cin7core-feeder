// DocuSeal webhook relay (sandbox only). Pure and injectable. Never logs or returns the body, the
// signature or the bypass. The bypass opens Vercel deployment protection only; Toolbox's webhook
// route still requires a valid DocuSeal HMAC over the exact bytes, which this relay cannot forge.

export const MAX_BODY_BYTES = 1024 * 1024;
export const UPSTREAM_PATH = "/api/webhooks/esign-docuseal";
const SIGNATURE = /^(\d{9,12})\.[0-9a-f]{64}$/i;
/** Same window Toolbox enforces; checked here too (no secret needed) so stale junk never reaches Toolbox. */
export const TOLERANCE_SECONDS = 300;

export interface RelayConfig {
  toolboxOrigin: string;
  bypass: string;
}

/** Exactly two variables; anything malformed disables the relay (fail closed). */
export function readConfig(env: Record<string, string | undefined>): RelayConfig | null {
  const origin = env.RELAY_TOOLBOX_ORIGIN ?? "";
  const bypass = env.RELAY_TOOLBOX_BYPASS ?? "";
  if (!/^[A-Za-z0-9]{32}$/.test(bypass)) return null;
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:" || u.username || u.password || u.pathname !== "/" || u.search || u.hash) return null;
    return { toolboxOrigin: u.origin, bypass };
  } catch {
    return null;
  }
}

const empty = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

async function readBounded(req: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) return null;
  if (!req.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export async function relay(req: Request, config: RelayConfig | null, fetchImpl: typeof fetch = fetch, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!config) return empty(404);
  if (req.method !== "POST") return empty(405);
  const signature = req.headers.get("x-docuseal-signature") ?? "";
  // Shape only (the relay holds no secret): unsigned noise never reaches Toolbox.
  const m = SIGNATURE.exec(signature.trim());
  if (!m) return empty(401);
  if (Math.abs(nowSeconds - Number(m[1])) > TOLERANCE_SECONDS) return empty(401);
  let body: Uint8Array<ArrayBuffer> | null;
  try {
    body = await readBounded(req);
  } catch {
    return empty(400); // the client aborted mid-body
  }
  if (!body) return empty(413);
  let upstream: Response;
  try {
    upstream = await fetchImpl(`${config.toolboxOrigin}${UPSTREAM_PATH}`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(55_000),
      // Exactly these three headers; nothing else from the caller is forwarded.
      headers: { "content-type": "application/json", "x-docuseal-signature": signature.trim(), "x-vercel-protection-bypass": config.bypass },
      body,
    });
  } catch {
    return empty(502); // Toolbox unreachable: DocuSeal retries
  }
  await upstream.arrayBuffer().catch(() => undefined);
  // Status only. A 3xx means the bypass did not apply (protection redirect): report a failure.
  return empty(upstream.status >= 300 && upstream.status < 400 ? 502 : upstream.status);
}
