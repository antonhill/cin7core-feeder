import "server-only";
// Production wiring for the provider webhook and the shared lifecycle engine (design record §5.3).
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { createServiceRoleClient } from "@/supabase/server";
import { loadCin7Credentials } from "@/cin7/load-credentials";
import { fetchSaleDetail } from "@/cin7/sales";
import { createSigningProvider } from "@/esign/registry";
import { validateQuote } from "@/esign/quote/validate";
import { commercialHash } from "@/esign/quote/canonical-hash";
import type { ProviderEvent, SigningProvider } from "@/esign/provider";
import { applyProviderState, DefiniteInputFailure, type LifecycleDeps } from "@/esign/lifecycle/apply";
import { supabaseLifecycleLookups, supabaseLifecycleRepo } from "@/esign/lifecycle/repo";
import { buildSendDeps } from "@/esign/send/server";
import { reconcileUnconfirmed } from "@/esign/send/flow";
import type { WebhookDeps, WebhookEvents } from "@/esign/webhook/handler";

type Env = Record<string, string | undefined>;
const log = (event: string, fields: Record<string, string>) => console.info(`[esign] ${event}`, fields);

export function buildLifecycleDeps(db: SupabaseClient, provider: SigningProvider, env: Env): LifecycleDeps {
  return {
    provider,
    repo: supabaseLifecycleRepo(db),
    async reconcile(orgId, requestId) {
      return reconcileUnconfirmed(buildSendDeps(db, orgId, env), { orgId, requestId });
    },
    async cin7GetSale(orgId, instanceId, saleId) {
      // Definite only when the instance row is GONE for this org (a direct, org-scoped check; no
      // error-text matching). An INACTIVE instance stays transient: deactivation can be temporary,
      // and needs_review on a signed quote is irreversible (the PR7 age bound escalates instead).
      const { data, error } = await db.from("cin7_instances").select("id").eq("id", instanceId).eq("org_id", orgId).maybeSingle();
      if (error) throw new Error(`esign lifecycle instance read failed: ${error.code ?? "unknown"}`);
      if (!data) throw new DefiniteInputFailure("cin7_instance_missing");
      return fetchSaleDetail(await loadCin7Credentials(db, orgId, instanceId), saleId);
    },
    validate: validateQuote,
    commercialHash,
    sha256: (b) => createHash("sha256").update(b).digest("hex"),
    log,
  };
}

function supabaseWebhookEvents(db: SupabaseClient): WebhookEvents {
  const fail = (what: string, code?: string): never => {
    throw new Error(`esign webhook ${what} failed: ${code ?? "unknown"}`);
  };
  return {
    async record(e: ProviderEvent) {
      const ins = await db
        .from("esign_webhook_events")
        .upsert(
          { provider: e.provider, dedup_key: e.dedupKey.slice(0, 512), event_type: e.providerType.slice(0, 64), provider_envelope_id: e.hint.envelopeId?.slice(0, 128) ?? null },
          { onConflict: "provider,dedup_key", ignoreDuplicates: true },
        );
      if (ins.error) fail("event insert", ins.error.code);
      const { data, error } = await db.from("esign_webhook_events").select("id, processing_state").eq("provider", e.provider).eq("dedup_key", e.dedupKey.slice(0, 512)).single();
      if (error || !data) fail("event read", error?.code);
      const r = data as { id: string; processing_state: string };
      return { id: r.id, state: r.processing_state };
    },
    async markProcessing(id) {
      const { data } = await db.from("esign_webhook_events").select("attempts").eq("id", id).single();
      const { error } = await db.from("esign_webhook_events").update({ processing_state: "processing", attempts: ((data as { attempts: number } | null)?.attempts ?? 0) + 1 }).eq("id", id);
      if (error) fail("event processing", error.code);
    },
    async markDone(id, link, state) {
      const { error } = await db
        .from("esign_webhook_events")
        .update({ processing_state: state, processed_at: new Date().toISOString(), last_error_code: null, ...(link ? { org_id: link.orgId, request_id: link.requestId } : {}) })
        .eq("id", id);
      if (error) fail("event done", error.code);
    },
    async markFailed(id, code) {
      const { error } = await db.from("esign_webhook_events").update({ processing_state: "failed", last_error_code: code.slice(0, 64) }).eq("id", id);
      if (error) fail("event failed", error.code);
    },
  };
}

export function buildWebhookDeps(env: Env = process.env): WebhookDeps {
  let client: SupabaseClient | null = null;
  const db = () => (client ??= createServiceRoleClient()); // only after the signature verifies
  let provider: SigningProvider | null = null;
  const getProvider = () => (provider ??= createSigningProvider("docuseal", env));
  return {
    env,
    now: () => new Date(),
    provider: getProvider,
    events: {
      record: (e) => supabaseWebhookEvents(db()).record(e),
      markProcessing: (id) => supabaseWebhookEvents(db()).markProcessing(id),
      markDone: (id, link, state) => supabaseWebhookEvents(db()).markDone(id, link, state),
      markFailed: (id, code) => supabaseWebhookEvents(db()).markFailed(id, code),
    },
    findByExternalId: (id) => supabaseLifecycleLookups(db()).byExternalId(id),
    findByEnvelopeId: (p, e) => supabaseLifecycleLookups(db()).byEnvelopeId(p, e),
    apply: (req) => applyProviderState(buildLifecycleDeps(db(), getProvider(), env), req),
    log,
  };
}
