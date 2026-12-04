import "server-only";
// Production wiring for the poller (design record §5.4).
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { createServiceRoleClient } from "@/supabase/server";
import { createSigningProvider } from "@/esign/registry";
import { applyProviderState } from "@/esign/lifecycle/apply";
import { buildLifecycleDeps } from "@/esign/webhook/server";
import { runReconcileBatch, type PollerCounts } from "@/esign/poller/engine";
import { supabasePollerRepo } from "@/esign/poller/repo";
import type { ReconcileHandlerDeps } from "@/esign/poller/handler";

type Env = Record<string, string | undefined>;
const log = (event: string, fields: Record<string, string>) => console.info(`[esign] poller ${event}`, fields);

/** One batch, optionally restricted to one org (the session-triggered "Reconcile now"). */
export async function runReconcile(env: Env, orgId: string | null, db: SupabaseClient = createServiceRoleClient()): Promise<PollerCounts> {
  const provider = createSigningProvider("docuseal", env);
  const lifecycle = buildLifecycleDeps(db, provider, env);
  return runReconcileBatch(
    { repo: supabasePollerRepo(db), provider, apply: (req) => applyProviderState(lifecycle, req), now: () => new Date(), holder: `poller-${randomUUID()}`, log },
    { orgId },
  );
}

export function buildReconcileHandlerDeps(env: Env = process.env): ReconcileHandlerDeps {
  let client: SupabaseClient | null = null;
  const db = () => (client ??= createServiceRoleClient()); // only after the signature verifies
  return {
    env,
    nowSeconds: () => Math.floor(Date.now() / 1000),
    async insertNonce(keyId, nonce) {
      const { error } = await db().from("esign_reconcile_nonces").insert({ key_id: keyId, nonce });
      if (!error) return true;
      if (error.code === "23505") return false;
      throw new Error(`esign reconcile nonce insert failed: ${error.code ?? "unknown"}`);
    },
    run: () => runReconcile(env, null, db()),
    log: (fields) => console.info("[esign] reconcile run", fields),
  };
}
