import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LIFECYCLE_COLUMNS, toRequest, type LifecycleRow } from "@/esign/lifecycle/repo";
import type { PollerRepo, PollerRequest } from "@/esign/poller/engine";

const NON_TERMINAL = ["claimed", "create_unconfirmed", "sent", "viewed", "completed_pending_recheck"];
const COLS = `${LIFECYCLE_COLUMNS}, created_at`;
const fail = (what: string, code?: string): never => {
  throw new Error(`esign poller ${what} failed: ${code ?? "unknown"}`);
};
const map = (rows: unknown[]): PollerRequest[] => (rows as (LifecycleRow & { created_at: string })[]).map((r) => ({ ...toRequest(r), createdAt: new Date(r.created_at) }));

/** PollerRepo over the 0131 schema. SERVICE-ROLE client. */
export function supabasePollerRepo(db: SupabaseClient): PollerRepo {
  return {
    async takeLease(holder, ttl) {
      const { data, error } = await db.rpc("esign_take_reconcile_lease", { p_holder: holder, p_ttl_seconds: ttl });
      if (error) fail("lease", error.code);
      return data === true;
    },
    async releaseLease(holder) {
      const { error } = await db.rpc("esign_release_reconcile_lease", { p_holder: holder });
      if (error) fail("lease release", error.code);
    },
    async cleanup() {
      const { error } = await db.rpc("esign_cleanup_expired", { p_limit: 500 });
      if (error) fail("cleanup", error.code);
    },
    async candidates({ orgId, olderThan, limit }) {
      let q = db.from("esign_requests").select(COLS).in("state", NON_TERMINAL).lt("updated_at", olderThan.toISOString()).order("updated_at", { ascending: true }).limit(limit);
      if (orgId) q = q.eq("org_id", orgId);
      const { data, error } = await q;
      if (error) fail("candidates", error.code);
      return map(data ?? []);
    },
    async sweepCandidates({ orgId, since, limit }) {
      let failed = db.from("esign_requests").select(COLS).eq("state", "send_failed").gte("terminal_at", since.toISOString()).order("terminal_at", { ascending: false }).limit(limit);
      if (orgId) failed = failed.eq("org_id", orgId);
      let dupes = db.from("esign_create_lookups").select("request_id").eq("outcome", "many").gte("looked_up_at", since.toISOString()).limit(limit);
      if (orgId) dupes = dupes.eq("org_id", orgId);
      const [f, d] = await Promise.all([failed, dupes]);
      if (f.error) fail("sweep send_failed", f.error.code);
      if (d.error) fail("sweep duplicates", d.error.code);
      const ids = [...new Set(((d.data ?? []) as { request_id: string }[]).map((r) => r.request_id))].slice(0, limit);
      let adopted: PollerRequest[] = [];
      if (ids.length) {
        const a = await db.from("esign_requests").select(COLS).in("id", ids).not("provider_envelope_id", "is", null);
        if (a.error) fail("sweep adopted", a.error.code);
        adopted = map(a.data ?? []);
      }
      return [...map(f.data ?? []), ...adopted].slice(0, limit);
    },
    async transition(requestId, from, to) {
      const { data, error } = await db.from("esign_requests").update({ state: to }).eq("id", requestId).eq("state", from).select("id");
      if (error) fail(`transition ${from}->${to}`, error.code);
      return (data ?? []).length === 1;
    },
  };
}
