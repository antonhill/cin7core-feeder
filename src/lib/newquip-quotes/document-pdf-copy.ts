// A database copy of each issued customer PDF (migration 0148), so the public portal can serve the PDF without any Storage credential. Best effort at issue time (Storage stays the master and
// the application works before the migration is applied); the backfill is for documents issued earlier and is run only by an owner-approved operation, never automatically.
import { createHash } from "node:crypto";
import type { createServiceRoleClient } from "@/supabase/server";

type Db = ReturnType<typeof createServiceRoleClient>;
const TABLE = "newquip_quote_document_pdfs";
export const toByteaHex = (b: Uint8Array): string => `\\x${Buffer.from(b).toString("hex")}`;
const missingTable = (m: string): boolean => /does not exist|schema cache|relation|could not find the table/i.test(m);

/** Stores the copy. Returns "stored", "exists", "unavailable" (the migration is not applied) or "failed"; never throws, so issuing a document is never blocked by it. */
export async function storePdfCopy(db: Db, orgId: string, documentId: string, bytes: Uint8Array): Promise<"stored" | "exists" | "unavailable" | "failed"> {
  const r = await db.from(TABLE).insert({ document_id: documentId, org_id: orgId, pdf: toByteaHex(bytes), sha256: createHash("sha256").update(bytes).digest("hex") });
  if (!r.error) return "stored";
  const m = r.error.message ?? "";
  if (/duplicate key|unique/i.test(m)) return "exists";
  return missingTable(m) ? "unavailable" : "failed";
}

/** Copies issued documents that have no copy yet, verifying each file against the SHA-256 recorded at issue. OWNER-APPROVED OPERATION ONLY (scripts/newquip-pdf-backfill.ts).
 *  - `onlyLinked` (default true): only documents that an emailed response link points at, because those are the only documents the portal can ever serve. Superseded or test-only documents nobody was sent are left alone.
 *  - `dryRun`: reads and verifies every file but writes NOTHING; `copied` then counts the copies that WOULD be written. */
export async function backfillDocumentPdfCopies(
  db: Db, orgId: string, download: (path: string) => Promise<Uint8Array>, opts: { dryRun?: boolean; onlyLinked?: boolean } = {},
): Promise<{ copied: number; already: number; mismatched: string[]; failed: string[]; skippedUnlinked: number; dryRun: boolean }> {
  const dryRun = opts.dryRun === true; const onlyLinked = opts.onlyLinked !== false;
  const docs = await db.from("newquip_quote_documents").select("id, storage_path, content_hash").eq("org_id", orgId);
  if (docs.error) throw new Error(`backfill: ${docs.error.message}`);
  const have = await db.from(TABLE).select("document_id").eq("org_id", orgId);
  if (have.error) throw new Error(`backfill: ${have.error.message}`);
  const done = new Set(((have.data ?? []) as Array<{ document_id: string }>).map((x) => x.document_id));
  let linked: Set<string> | null = null;
  if (onlyLinked) {
    const l = await db.from("newquip_response_links").select("document_id").eq("org_id", orgId);
    if (l.error) throw new Error(`backfill: ${l.error.message}`);
    linked = new Set(((l.data ?? []) as Array<{ document_id: string }>).map((x) => x.document_id));
  }
  // PostgREST returns at most 1000 rows per query: refuse rather than plan from a silently truncated list
  for (const [n, r] of [["documents", docs.data], ["copies", have.data]] as const) if ((r ?? []).length >= 1000) throw new Error(`backfill: ${n} list reached the 1000-row query limit; page the query before relying on these counts`);
  if (linked && linked.size >= 1000) throw new Error("backfill: link list reached the 1000-row query limit; page the query before relying on these counts");
  const out = { copied: 0, already: 0, mismatched: [] as string[], failed: [] as string[], skippedUnlinked: 0, dryRun };
  for (const d of (docs.data ?? []) as Array<{ id: string; storage_path: string; content_hash: string }>) {
    if (done.has(d.id)) { out.already += 1; continue; }
    if (linked && !linked.has(d.id)) { out.skippedUnlinked += 1; continue; }
    try {
      const bytes = await download(d.storage_path);
      if (createHash("sha256").update(bytes).digest("hex") !== d.content_hash) { out.mismatched.push(d.id); continue; }
      if (dryRun) { out.copied += 1; continue; }
      const s = await storePdfCopy(db, orgId, d.id, bytes);
      if (s === "stored" || s === "exists") out.copied += s === "stored" ? 1 : 0; else out.failed.push(d.id);
    } catch { out.failed.push(d.id); }
  }
  return out;
}
