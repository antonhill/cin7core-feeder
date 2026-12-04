import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EvidenceKind, LifecycleRepo, LifecycleRequest, StoreResult } from "@/esign/lifecycle/apply";
import { createHash } from "node:crypto";
import { ESIGN_BUCKET } from "@/esign/send/repo";

export const LIFECYCLE_COLUMNS =
  "id, org_id, state, cin7_instance_id, sale_id, commercial_sha256, original_pdf_sha256, provider_mode, provider, provider_envelope_id, provider_signer_id, required_verification, late_completion_flag, completed_at, expires_at";

export type LifecycleRow = {
  id: string;
  org_id: string;
  state: string;
  cin7_instance_id: string;
  sale_id: string;
  commercial_sha256: string;
  original_pdf_sha256: string;
  provider_mode: "test" | "live";
  provider: string;
  provider_envelope_id: string | null;
  provider_signer_id: string | null;
  required_verification: string;
  late_completion_flag: boolean;
  completed_at: string | null;
  expires_at: string;
};

export const toRequest = (r: LifecycleRow): LifecycleRequest => ({
  id: r.id,
  orgId: r.org_id,
  state: r.state,
  instanceId: r.cin7_instance_id,
  saleId: r.sale_id,
  commercialSha256: r.commercial_sha256,
  originalPdfSha256: r.original_pdf_sha256,
  providerMode: r.provider_mode,
  provider: r.provider,
  envelopeId: r.provider_envelope_id,
  signerId: r.provider_signer_id,
  requiredVerification: r.required_verification,
  lateCompletionFlag: r.late_completion_flag,
  completedAt: r.completed_at ? new Date(r.completed_at) : null,
  expiresAt: new Date(r.expires_at),
});

/** esign_documents.byte_size check and the bucket's file size limit (0131). */
export const MAX_EVIDENCE_BYTES = 20 * 1024 * 1024;

const fail = (what: string, code?: string): never => {
  throw new Error(`esign lifecycle ${what} failed: ${code ?? "unknown"}`);
};

/** Lookups used to map a provider event to a request. SERVICE-ROLE client. */
export function supabaseLifecycleLookups(db: SupabaseClient) {
  return {
    async byExternalId(externalId: string): Promise<LifecycleRequest | null> {
      const { data, error } = await db.from("esign_requests").select(LIFECYCLE_COLUMNS).eq("external_id", externalId).maybeSingle();
      if (error) fail("request read", error.code);
      return data ? toRequest(data as LifecycleRow) : null;
    },
    async byEnvelopeId(provider: string, envelopeId: string): Promise<LifecycleRequest | null> {
      const { data, error } = await db.from("esign_requests").select(LIFECYCLE_COLUMNS).eq("provider", provider).eq("provider_envelope_id", envelopeId).limit(2);
      if (error) fail("request read", error.code);
      const rows = (data ?? []) as LifecycleRow[];
      return rows.length === 1 ? toRequest(rows[0]) : null; // ambiguous -> no match
    },
  };
}

/** LifecycleRepo over the 0131 schema. SERVICE-ROLE client. */
export function supabaseLifecycleRepo(db: SupabaseClient): LifecycleRepo {
  return {
    async transition(requestId, from, to) {
      const { data, error } = await db.from("esign_requests").update({ state: to }).eq("id", requestId).eq("state", from).select("id");
      if (error) fail(`transition ${from}->${to}`, error.code);
      return (data ?? []).length === 1;
    },

    async flagLate(requestId) {
      const { error } = await db.from("esign_requests").update({ late_completion_flag: true }).eq("id", requestId).neq("state", "accepted").eq("late_completion_flag", false);
      if (error) fail("late flag", error.code);
    },

    async storeEvidence(req, kind: EvidenceKind, bytes, sha256, signatureValid): Promise<StoreResult> {
      // Definite: the schema and bucket can never hold these, so retrying would loop forever.
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_EVIDENCE_BYTES) return "unstorable";
      // Re-processing (webhook retry, poller) must be idempotent and must never replace evidence.
      const existing = await db.from("esign_documents").select("sha256").eq("request_id", req.id).eq("kind", kind).maybeSingle();
      if (existing.error) fail("document read", existing.error.code);
      if (existing.data) return (existing.data as { sha256: string }).sha256 === sha256 ? "exists_same" : "exists_different";

      const path = `${req.orgId}/${req.id}/${kind}.pdf`;
      const up = await db.storage.from(ESIGN_BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: false });
      // An object without a row (a previous attempt died between the two writes) is accepted only
      // if its bytes hash to the same value; otherwise it is left untouched and reported.
      if (up.error) {
        const dl = await db.storage.from(ESIGN_BUCKET).download(path);
        if (dl.error || !dl.data) fail("evidence upload", "upload_failed");
        const got = createHash("sha256").update(new Uint8Array(await (dl.data as Blob).arrayBuffer())).digest("hex");
        if (got !== sha256) return "exists_different";
      }
      const { error } = await db.from("esign_documents").insert({
        org_id: req.orgId,
        request_id: req.id,
        kind,
        storage_path: path,
        sha256,
        byte_size: bytes.byteLength,
        signature_valid: kind === "signed_pdf" ? signatureValid === true : null,
      });
      if (error) {
        if (error.code === "23505") {
          // A concurrent process stored this kind first: compare with what it stored.
          const again = await db.from("esign_documents").select("sha256").eq("request_id", req.id).eq("kind", kind).maybeSingle();
          if (again.error || !again.data) fail("document re-read", again.error?.code);
          return (again.data as { sha256: string }).sha256 === sha256 ? "exists_same" : "exists_different";
        }
        fail("document row", error.code);
      }
      return "stored";
    },
  };
}
