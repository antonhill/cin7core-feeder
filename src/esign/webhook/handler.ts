import "server-only";
// Provider webhook (design record §5.3). Order:
//   kill switch (404) -> bounded raw body -> verifyWebhook (HMAC, 300 s window, constant time;
//   failure: 401, no body, NO database write) -> parse -> dedup row (unique provider+dedup_key;
//   `done`/`ignored` -> 200) -> map to a request by external id, else by envelope id (none:
//   recorded `ignored`, 200) -> applyProviderState, which re-reads the envelope from the API ->
//   `done` (200), or `failed` + 503 on a transient failure so the provider retries.
// Logs carry allow-listed fields only: never the body, signatures or personal data.
import type { ProviderEvent, SigningProvider } from "@/esign/provider";
import type { ApplyOutcome, LifecycleRequest } from "@/esign/lifecycle/apply";

export const MAX_WEBHOOK_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WebhookEvents {
  /** Inserts (provider, dedupKey) if new; returns the row's id and processing state. */
  record(e: ProviderEvent): Promise<{ id: string; state: string }>;
  markProcessing(id: string): Promise<void>;
  markDone(id: string, link: { orgId: string; requestId: string } | null, state: "done" | "ignored"): Promise<void>;
  markFailed(id: string, code: string): Promise<void>;
}

export interface WebhookDeps {
  env: Record<string, string | undefined>;
  now(): Date;
  provider(): SigningProvider;
  events: WebhookEvents;
  findByExternalId(id: string): Promise<LifecycleRequest | null>;
  findByEnvelopeId(provider: string, envelopeId: string): Promise<LifecycleRequest | null>;
  apply(req: LifecycleRequest): Promise<ApplyOutcome>;
  log(event: string, fields: Record<string, string>): void;
}

const empty = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

async function readBounded(req: Request): Promise<Buffer | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > MAX_WEBHOOK_BYTES) return null;
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_WEBHOOK_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (deps.env.ESIGN_ENABLED !== "true") return empty(404);
  if (req.method !== "POST") return empty(405);
  let provider: SigningProvider;
  try {
    provider = deps.provider();
  } catch {
    return empty(404); // not configured: nothing to verify against, nothing is written
  }
  const raw = await readBounded(req);
  if (!raw) return empty(413);

  const v = provider.verifyWebhook(raw, req.headers, deps.now());
  if (!v.ok) {
    deps.log("webhook_rejected", { reason: v.reason });
    return empty(401);
  }

  let event: ProviderEvent;
  try {
    event = provider.parseWebhook(raw);
  } catch {
    deps.log("webhook_malformed", { provider: provider.id });
    return empty(400);
  }

  const rec = await deps.events.record(event);
  if (rec.state === "done" || rec.state === "ignored") return empty(200);
  await deps.events.markProcessing(rec.id);

  try {
    const h = event.hint;
    let request: LifecycleRequest | null = null;
    if (h.externalId && UUID.test(h.externalId)) request = await deps.findByExternalId(h.externalId);
    if (!request && h.envelopeId) request = await deps.findByEnvelopeId(provider.id, h.envelopeId);
    if (!request) {
      // A submission Toolbox did not create (shared account): recorded and ignored (§5.3 step 4).
      await deps.events.markDone(rec.id, null, "ignored");
      deps.log("webhook_ignored", { provider: provider.id, type: event.providerType.slice(0, 64) });
      return empty(200);
    }
    const outcome = await deps.apply(request);
    if (outcome.result === "retry") {
      await deps.events.markFailed(rec.id, outcome.reason);
      deps.log("webhook_retry", { requestId: request.id, reason: outcome.reason });
      return empty(503);
    }
    await deps.events.markDone(rec.id, { orgId: request.orgId, requestId: request.id }, "done");
    deps.log("webhook_done", { requestId: request.id, result: outcome.result, ...("to" in outcome ? { to: outcome.to } : {}) });
    return empty(200);
  } catch (e) {
    const code = e instanceof Error && /failed: [A-Za-z0-9_]+$/.test(e.message) ? e.message.slice(-40) : "unexpected";
    await deps.events.markFailed(rec.id, code.slice(0, 64)).catch(() => undefined);
    deps.log("webhook_error", { code });
    return empty(503);
  }
}
