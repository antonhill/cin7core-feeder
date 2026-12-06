import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { LIFECYCLE_COLUMNS, toRequest, type LifecycleRow } from "@/esign/lifecycle/repo";
import { windowRanges, type PollerRepo, type PollerRequest } from "@/esign/poller/engine";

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
    async cooldown(subject, windowSeconds) {
      // Domain-separated, hashed subject in the 0131 counter table (scope 'key'); max 1 per window.
      const hash = createHash("sha256").update(`esign-poller-v1:${subject}`).digest("hex");
      const { data, error } = await db.rpc("esign_rate_limit_hit", { p_scope: "key", p_subject_hash: hash, p_window_seconds: windowSeconds, p_max: 1 });
      if (error) fail("cooldown", error.code);
      return data === true;
    },
    async dueForExpiry({ orgId, before, limit }) {
      let q = db.from("esign_requests").select(COLS).in("state", ["sent", "viewed"]).lte("expires_at", before.toISOString());
      if (orgId) q = q.eq("org_id", orgId);
      const { data, error } = await q.order("expires_at", { ascending: true }).limit(limit);
      if (error) fail("due", error.code);
      return map(data ?? []);
    },
    async inProgress({ orgId, state, olderThan, createdBefore, limit }) {
      return randomWindow(db, { orgId, states: [state], olderThan, createdBefore, limit });
    },
    async waiting({ orgId, olderThan, limit }) {
      return randomWindow(db, { orgId, states: ["sent", "viewed"], olderThan, limit });
    },
    async sweepFailed({ orgId, since, limit }) {
      let q = db.from("esign_requests").select(COLS).or("state.eq.send_failed,and(state.eq.needs_review,provider_envelope_id.is.null)").gte("terminal_at", since.toISOString());
      if (orgId) q = q.eq("org_id", orgId);
      const { data, error } = await q.order("terminal_at", { ascending: false }).limit(limit);
      if (error) fail("sweep failed", error.code);
      return map(data ?? []);
    },
    async sweepDuplicates({ orgId, since, limit }) {
      let dq = db.from("esign_create_lookups").select("request_id, looked_up_at").eq("outcome", "many").gte("looked_up_at", since.toISOString());
      if (orgId) dq = dq.eq("org_id", orgId);
      const d = await dq.order("looked_up_at", { ascending: false }).limit(limit * 4);
      if (d.error) fail("sweep duplicates", d.error.code);
      const ids = [...new Set(((d.data ?? []) as { request_id: string }[]).map((r) => r.request_id))].slice(0, limit);
      if (!ids.length) return [];
      const a = await db.from("esign_requests").select(COLS).in("id", ids).not("provider_envelope_id", "is", null);
      if (a.error) fail("sweep adopted", a.error.code);
      return map(a.data ?? []);
    },
    async sweepLate({ orgId, since, limit }) {
      let q = db.from("esign_requests").select(COLS).in("state", ["archived", "superseded", "expired"]).not("provider_envelope_id", "is", null).is("completed_at", null).gte("terminal_at", since.toISOString());
      if (orgId) q = q.eq("org_id", orgId);
      const c = await q.order("terminal_at", { ascending: false }).limit(200);
      if (c.error) fail("sweep late", c.error.code);
      const rows = map(c.data ?? []);
      if (!rows.length) return [];
      const d = await db.from("esign_documents").select("request_id").eq("kind", "signed_pdf").in("request_id", rows.map((r) => r.id));
      if (d.error) fail("sweep late documents", d.error.code);
      const held = new Set(((d.data ?? []) as { request_id: string }[]).map((r) => r.request_id));
      // A random subset, so no fixed order can starve older rows.
      return rows.filter((r) => !held.has(r.id)).sort(() => Math.random() - 0.5).slice(0, limit);
    },
    async transition(requestId, from, to) {
      const { data, error } = await db.from("esign_requests").update({ state: to }).eq("id", requestId).eq("state", from).select("id");
      if (error) fail(`transition ${from}->${to}`, error.code);
      return (data ?? []).length === 1;
    },
  };
}

/** Random wrapping window over a stable order (created_at, id); see windowRanges. */
async function randomWindow(
  db: SupabaseClient,
  o: { orgId: string | null; states: string[]; olderThan: Date; createdBefore?: Date; limit: number },
): Promise<PollerRequest[]> {
  let head = db.from("esign_requests").select("id", { count: "exact", head: true }).in("state", o.states).lt("updated_at", o.olderThan.toISOString());
  if (o.createdBefore) head = head.lt("created_at", o.createdBefore.toISOString());
  if (o.orgId) head = head.eq("org_id", o.orgId);
  const counted = await head;
  if (counted.error) fail("window count", counted.error.code);
  const out: PollerRequest[] = [];
  for (const [from, to] of windowRanges(counted.count ?? 0, o.limit, Math.random())) {
    let q = db.from("esign_requests").select(COLS).in("state", o.states).lt("updated_at", o.olderThan.toISOString());
    if (o.createdBefore) q = q.lt("created_at", o.createdBefore.toISOString());
    if (o.orgId) q = q.eq("org_id", o.orgId);
    const { data, error } = await q.order("created_at", { ascending: true }).order("id", { ascending: true }).range(from, to);
    if (error) fail("window", error.code);
    out.push(...map(data ?? []));
  }
  return out;
}
