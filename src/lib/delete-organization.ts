import type { SupabaseClient } from "@supabase/supabase-js";

export interface DeleteOrgResult {
  ok: boolean;
  error?: string;
  /** True when the org was NOT deleted because signed e-sign evidence is under a retention hold. */
  retained?: boolean;
}

/** PostgREST "function not found": the e-sign migration is not applied, so no e-sign rows can exist. */
const FUNCTION_NOT_FOUND = "PGRST202";
const ESIGN_BUCKET = "esign-documents";

type RetentionBlocker = { request_id: string; evidence_retain_until: string | null; legal_hold: boolean };

/**
 * Retention pre-check (e-sign design record §7, O10). Runs BEFORE any side effect so a held org is
 * never half-deleted. Returns null when deletion may proceed, or the refusal to return.
 * Fails closed: any error other than "the function does not exist" refuses the deletion.
 */
async function esignRetentionRefusal(db: SupabaseClient, orgId: string): Promise<DeleteOrgResult | null> {
  const { data, error } = await db.rpc("esign_org_retention_blockers", { p_org_id: orgId });
  if (error) {
    if (error.code === FUNCTION_NOT_FOUND) return null;
    return { ok: false, error: `Could not check e-sign evidence retention, so nothing was deleted: ${error.message}` };
  }
  const blockers = (data ?? []) as RetentionBlocker[];
  if (blockers.length === 0) return null;
  const legal = blockers.some((b) => b.legal_hold);
  const dates = blockers.map((b) => b.evidence_retain_until).filter((d): d is string => d !== null);
  const indefinite = dates.includes("infinity");
  const latest = dates.filter((d) => d !== "infinity").sort().at(-1);
  const until = indefinite || latest === undefined ? "further notice" : latest.slice(0, 10);
  const reason = legal ? "Signed e-sign evidence is under a legal hold" : `Signed e-sign evidence is retained until ${until}`;
  return { ok: false, retained: true, error: `${reason}, so nothing was deleted.` };
}

/** Best-effort removal of the org's private e-sign objects after the rows are gone. Leftovers are
 *  found later by esign_orphan_storage_objects(); an unknown bucket (migration not applied) is ignored. */
async function removeEsignObjects(db: SupabaseClient, orgId: string): Promise<void> {
  const bucket = db.storage.from(ESIGN_BUCKET);
  const { data: folders } = await bucket.list(orgId, { limit: 1000 });
  for (const folder of folders ?? []) {
    const prefix = `${orgId}/${folder.name}`;
    const { data: files } = await bucket.list(prefix, { limit: 100 });
    if (files && files.length > 0) await bucket.remove(files.map((f) => `${prefix}/${f.name}`));
  }
}

/**
 * Permanently deletes an organization and everything scoped to it. Every
 * org_id foreign key across the schema is ON DELETE CASCADE (confirmed live
 * 2026-07-09 against every table referencing organizations — instances,
 * products, customers, suppliers, sales, sync state, activity log, etc), so
 * this one row delete is sufficient; no manual per-table cleanup needed.
 * Also best-effort removes the org's logo file(s) from the "org-logos"
 * storage bucket first — that's not a DB foreign key, so the cascade
 * wouldn't touch it, but a failure here doesn't block the actual delete
 * since an orphaned logo file is harmless (just wasted storage).
 *
 * E-sign retention (migration 0131): an org whose signed e-sign evidence is
 * under a retention hold is refused BEFORE any side effect ({ retained: true });
 * the database refuses the same delete as a backstop. Orgs without e-sign
 * rows (every org until e-sign is enabled) take exactly the path above. The
 * org's private e-sign objects are removed best-effort after the delete.
 *
 * Shared by both the manual admin action (src/app/admin/actions.ts) and the
 * automatic trial-expiry cron (src/app/api/delete-expired-trials/route.ts)
 * so there's exactly one deletion code path to trust.
 */
export async function deleteOrganizationById(db: SupabaseClient, orgId: string): Promise<DeleteOrgResult> {
  try {
    const refusal = await esignRetentionRefusal(db, orgId);
    if (refusal) return refusal;

    const { data: files } = await db.storage.from("org-logos").list(orgId);
    if (files && files.length > 0) {
      await db.storage.from("org-logos").remove(files.map((f) => `${orgId}/${f.name}`));
    }

    const { error } = await db.from("organizations").delete().eq("id", orgId);
    if (error) return { ok: false, error: error.message };

    try {
      await removeEsignObjects(db, orgId);
    } catch {
      // Orphans are reported by esign_orphan_storage_objects(); the org itself is already deleted.
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Unknown error" };
  }
}
