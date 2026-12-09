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

/** Copies every issued document that has no copy yet, verifying each file against the SHA-256 recorded at issue. OWNER-APPROVED OPERATION ONLY. Returns counts; a mismatching file is skipped and reported. */
export async function backfillDocumentPdfCopies(db: Db, orgId: string, download: (path: string) => Promise<Uint8Array>): Promise<{ copied: number; already: number; mismatched: string[]; failed: string[] }> {
  const docs = await db.from("newquip_quote_documents").select("id, storage_path, content_hash").eq("org_id", orgId);
  if (docs.error) throw new Error(`backfill: ${docs.error.message}`);
  const have = await db.from(TABLE).select("document_id").eq("org_id", orgId);
  if (have.error) throw new Error(`backfill: ${have.error.message}`);
  const done = new Set(((have.data ?? []) as Array<{ document_id: string }>).map((x) => x.document_id));
  const out = { copied: 0, already: 0, mismatched: [] as string[], failed: [] as string[] };
  for (const d of (docs.data ?? []) as Array<{ id: string; storage_path: string; content_hash: string }>) {
    if (done.has(d.id)) { out.already += 1; continue; }
    try {
      const bytes = await download(d.storage_path);
      if (createHash("sha256").update(bytes).digest("hex") !== d.content_hash) { out.mismatched.push(d.id); continue; }
      const s = await storePdfCopy(db, orgId, d.id, bytes);
      if (s === "stored" || s === "exists") out.copied += s === "stored" ? 1 : 0; else out.failed.push(d.id);
    } catch { out.failed.push(d.id); }
  }
  return out;
}
