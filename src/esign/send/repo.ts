import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClaimRow, EsignSendRepo, LookupOutcome, StoredRequest } from "@/esign/send/flow";

export const ESIGN_BUCKET = "esign-documents";
const ACTIVE_SALE_INDEX = "esign_requests_one_active_per_sale";

/** EsignSendRepo over the 0131 schema. Must be given a SERVICE-ROLE client (members cannot write). */
export function supabaseEsignSendRepo(db: SupabaseClient): EsignSendRepo {
  return {
    async claim(row: ClaimRow) {
      const { data, error } = await db
        .from("esign_requests")
        .insert({
          org_id: row.orgId,
          cin7_instance_id: row.instanceId,
          sale_id: row.saleId,
          order_number: row.orderNumber,
          provider: row.provider,
          provider_mode: row.providerMode,
          recipient_email: row.recipientEmail,
          recipient_name: row.recipientName,
          recipient_source: row.recipientSource,
          pdf_source: row.pdfSource,
          upload_reason: row.uploadReason,
          snapshot: row.snapshot,
          commercial_sha256: row.commercialSha256,
          original_pdf_sha256: row.originalPdfSha256,
          matcher_report: row.matcherReport,
          expires_at: row.expiresAt.toISOString(),
          created_by: row.createdBy,
        })
        .select("id")
        .single();
      if (error) {
        if (error.code === "23505" && `${error.message} ${error.details ?? ""}`.includes(ACTIVE_SALE_INDEX)) {
          return { ok: false as const, reason: "active_request_exists" as const };
        }
        throw new Error(`esign claim failed: ${error.code ?? "unknown"}`);
      }
      return { ok: true as const, requestId: (data as { id: string }).id };
    },

    async storeOriginalPdf(orgId, requestId, bytes, sha256) {
      const path = `${orgId}/${requestId}/original_pdf.pdf`;
      const { error: upErr } = await db.storage.from(ESIGN_BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: false });
      if (upErr) throw new Error("esign original PDF upload failed");
      const { error } = await db.from("esign_documents").insert({
        org_id: orgId,
        request_id: requestId,
        kind: "original_pdf",
        storage_path: path,
        sha256,
        byte_size: bytes.byteLength,
      });
      if (error) {
        // Do not leave an object that its (still existing) request row cannot account for.
        await db.storage.from(ESIGN_BUCKET).remove([path]).catch(() => undefined);
        throw new Error(`esign document row failed: ${error.code ?? "unknown"}`);
      }
    },

    async transition(requestId, from, to, envelope) {
      const patch: Record<string, string> = { state: to };
      if (envelope) {
        patch.provider_envelope_id = envelope.envelopeId;
        patch.provider_signer_id = envelope.signerId;
      }
      const { data, error } = await db.from("esign_requests").update(patch).eq("id", requestId).eq("state", from).select("id");
      if (error) throw new Error(`esign transition ${from}->${to} failed: ${error.code ?? "unknown"}`);
      return (data ?? []).length === 1;
    },

    async recordLookup(orgId, requestId, matchCount, outcome: LookupOutcome) {
      const { error } = await db.from("esign_create_lookups").insert({ org_id: orgId, request_id: requestId, match_count: matchCount, outcome });
      if (error) throw new Error(`esign lookup record failed: ${error.code ?? "unknown"}`);
    },

    async loadRequest(orgId, requestId): Promise<StoredRequest | null> {
      const { data, error } = await db
        .from("esign_requests")
        .select("state, cin7_instance_id, recipient_email, expires_at, order_number, provider_mode, recipient_source")
        .eq("id", requestId)
        .eq("org_id", orgId)
        .maybeSingle();
      if (error) throw new Error(`esign request read failed: ${error.code ?? "unknown"}`);
      if (!data) return null;
      const r = data as { state: string; cin7_instance_id: string; recipient_email: string; expires_at: string; order_number: string; provider_mode: string; recipient_source: string };
      return {
        state: r.state,
        instanceId: r.cin7_instance_id,
        recipientEmail: r.recipient_email,
        expiresAt: new Date(r.expires_at),
        orderNumber: r.order_number,
        // Unknown values fail closed: they never match a configured mode / are treated as manual.
        providerMode: r.provider_mode === "live" ? "live" : "test",
        recipientSource: r.recipient_source === "cin7_contact" ? "cin7_contact" : "manual",
      };
    },

    async insertToken(orgId, requestId, tokenSha256, expiresAt) {
      const { error } = await db.from("esign_signing_tokens").insert({ org_id: orgId, request_id: requestId, token_sha256: tokenSha256, expires_at: expiresAt.toISOString() });
      if (error) throw new Error(`esign token insert failed: ${error.code ?? "unknown"}`);
    },
  };
}
