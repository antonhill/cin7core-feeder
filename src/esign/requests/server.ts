import "server-only";
// Production wiring for the e-sign request list, detail, cancel and downloads (PR8).
//
// Tenancy: every function takes the CurrentOrg returned by requireEsignAccess; nothing accepts an
// org or actor id from the browser. Reads use the SESSION client (RLS: org members read their own
// org's rows) AND an explicit org filter, so either layer alone still isolates organisations.
// Writes and bucket reads use the service role, always filtered by the caller's org.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CurrentOrg } from "@/lib/current-org";
import { createServiceRoleClient } from "@/supabase/server";
import { createSessionClient } from "@/supabase/server-session";
import { createSigningProvider } from "@/esign/registry";
import { applyProviderState } from "@/esign/lifecycle/apply";
import { LIFECYCLE_COLUMNS, toRequest, type LifecycleRow } from "@/esign/lifecycle/repo";
import { buildLifecycleDeps } from "@/esign/webhook/server";
import { ESIGN_BUCKET } from "@/esign/send/repo";
import { cancelRequest, type CancelOutcome } from "@/esign/requests/cancel";
import { downloadEvidence, type DownloadResult } from "@/esign/requests/download";
import { EVIDENCE_KINDS, type EvidenceKind } from "@/esign/requests/status";
import { supabaseThrottle } from "@/esign/throttle";

type Env = Record<string, string | undefined>;
const log = (event: string, fields: Record<string, string>) => console.info(`[esign] ${event}`, fields);

export const LIST_LIMIT = 100;

const SUMMARY_COLUMNS =
  "id, order_number, sale_id, state, recipient_email, recipient_name, recipient_source, pdf_source, provider_mode, created_at, sent_at, completed_at, terminal_at, expires_at, late_completion_flag";

export type RequestSummary = {
  id: string;
  orderNumber: string;
  saleId: string;
  state: string;
  recipientEmail: string;
  recipientName: string | null;
  recipientSource: "cin7_contact" | "manual";
  pdfSource: "cin7_attachment" | "upload";
  providerMode: "test" | "live";
  createdAt: string;
  sentAt: string | null;
  completedAt: string | null;
  terminalAt: string | null;
  expiresAt: string;
  lateCompletion: boolean;
};

export type RequestDocument = { kind: EvidenceKind; sha256: string; byteSize: number; signatureValid: boolean | null; createdAt: string };

export type RequestDetail = RequestSummary & {
  uploadReason: string | null;
  commercialSha256: string;
  originalPdfSha256: string;
  evidenceRetainUntil: string | null;
  legalHold: boolean;
  documents: RequestDocument[];
};

type SummaryRow = {
  id: string; order_number: string; sale_id: string; state: string; recipient_email: string; recipient_name: string | null;
  recipient_source: "cin7_contact" | "manual"; pdf_source: "cin7_attachment" | "upload"; provider_mode: "test" | "live";
  created_at: string; sent_at: string | null; completed_at: string | null; terminal_at: string | null; expires_at: string; late_completion_flag: boolean;
};

const toSummary = (r: SummaryRow): RequestSummary => ({
  id: r.id, orderNumber: r.order_number, saleId: r.sale_id, state: r.state, recipientEmail: r.recipient_email, recipientName: r.recipient_name,
  recipientSource: r.recipient_source, pdfSource: r.pdf_source, providerMode: r.provider_mode, createdAt: r.created_at, sentAt: r.sent_at,
  completedAt: r.completed_at, terminalAt: r.terminal_at, expiresAt: r.expires_at, lateCompletion: r.late_completion_flag,
});

/** Newest first, the caller's org only. Throws on a read error (the page shows a neutral failure). */
export async function listOrgRequests(current: CurrentOrg, db?: SupabaseClient): Promise<RequestSummary[]> {
  const client = db ?? (await createSessionClient());
  const { data, error } = await client.from("esign_requests").select(SUMMARY_COLUMNS).eq("org_id", current.orgId).order("created_at", { ascending: false }).limit(LIST_LIMIT);
  if (error) throw new Error(`esign request list failed: ${error.code ?? "unknown"}`);
  return ((data ?? []) as SummaryRow[]).map(toSummary);
}

/** One request of the caller's org, with its evidence records; null when absent or another org's. */
export async function getOrgRequest(current: CurrentOrg, requestId: string, db?: SupabaseClient): Promise<RequestDetail | null> {
  const client = db ?? (await createSessionClient());
  const { data, error } = await client
    .from("esign_requests")
    .select(`${SUMMARY_COLUMNS}, org_id, upload_reason, commercial_sha256, original_pdf_sha256, evidence_retain_until, legal_hold`)
    .eq("org_id", current.orgId)
    .eq("id", requestId)
    .maybeSingle();
  if (error) throw new Error(`esign request read failed: ${error.code ?? "unknown"}`);
  if (!data) return null;
  const r = data as SummaryRow & { org_id: string; upload_reason: string | null; commercial_sha256: string; original_pdf_sha256: string; evidence_retain_until: string | null; legal_hold: boolean };
  if (r.org_id !== current.orgId) return null;
  const docs = await client.from("esign_documents").select("kind, sha256, byte_size, signature_valid, created_at").eq("org_id", current.orgId).eq("request_id", requestId);
  if (docs.error) throw new Error(`esign document list failed: ${docs.error.code ?? "unknown"}`);
  const documents = ((docs.data ?? []) as { kind: EvidenceKind; sha256: string; byte_size: number; signature_valid: boolean | null; created_at: string }[])
    .filter((d) => (EVIDENCE_KINDS as readonly string[]).includes(d.kind))
    .sort((a, b) => EVIDENCE_KINDS.indexOf(a.kind) - EVIDENCE_KINDS.indexOf(b.kind))
    .map((d) => ({ kind: d.kind, sha256: d.sha256, byteSize: d.byte_size, signatureValid: d.signature_valid, createdAt: d.created_at }));
  return {
    ...toSummary(r),
    uploadReason: r.upload_reason,
    commercialSha256: r.commercial_sha256,
    originalPdfSha256: r.original_pdf_sha256,
    evidenceRetainUntil: r.evidence_retain_until,
    legalHold: r.legal_hold,
    documents,
  };
}

/** Owner/admin (or Spark super-admin) of the caller's org: only decides whether write controls are SHOWN. */
export async function canWrite(current: CurrentOrg, db: SupabaseClient = createServiceRoleClient()): Promise<boolean> {
  const sa = await db.from("super_admins").select("user_id").eq("user_id", current.userId).maybeSingle();
  if (sa.data) return true;
  const m = await db.from("org_members").select("role").eq("org_id", current.orgId).eq("user_id", current.userId).maybeSingle();
  const role = (m.data as { role?: string } | null)?.role;
  return role === "owner" || role === "admin";
}

export async function cancelForOrg(current: CurrentOrg, requestId: string, env: Env = process.env, db: SupabaseClient = createServiceRoleClient()): Promise<CancelOutcome> {
  const provider = createSigningProvider("docuseal", env);
  const lifecycle = buildLifecycleDeps(db, provider, env);
  return cancelRequest(
    {
      provider,
      async load(orgId, id) {
        const { data, error } = await db.from("esign_requests").select(LIFECYCLE_COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
        if (error) throw new Error(`esign cancel read failed: ${error.code ?? "unknown"}`);
        return data ? toRequest(data as LifecycleRow) : null;
      },
      apply: (req) => applyProviderState(lifecycle, req),
      async transition(orgId, id, from, to) {
        const { data, error } = await db.from("esign_requests").update({ state: to }).eq("org_id", orgId).eq("id", id).eq("state", from).select("id");
        if (error) throw new Error(`esign cancel transition failed: ${error.code ?? "unknown"}`);
        return (data ?? []).length === 1;
      },
      async revokeTokens(orgId, id) {
        const { data, error } = await db
          .from("esign_signing_tokens")
          .update({ revoked_at: new Date().toISOString() })
          .eq("org_id", orgId)
          .eq("request_id", id)
          .is("revoked_at", null)
          .select("id");
        if (error) throw new Error(`esign token revocation failed: ${error.code ?? "unknown"}`);
        return (data ?? []).length;
      },
      log,
    },
    { orgId: current.orgId, requestId, actorUserId: current.userId },
  );
}

export async function downloadForOrg(current: CurrentOrg, requestId: string, kind: string, db: SupabaseClient = createServiceRoleClient()): Promise<DownloadResult> {
  const session = await createSessionClient();
  const throttle = supabaseThrottle(db);
  return downloadEvidence(
    {
      async findDocument(orgId, id, k) {
        const { data, error } = await session
          .from("esign_documents")
          .select("storage_path, sha256, byte_size, org_id, request_id")
          .eq("org_id", orgId)
          .eq("request_id", id)
          .eq("kind", k)
          .maybeSingle();
        if (error || !data) return null;
        const d = data as { storage_path: string; sha256: string; byte_size: number; org_id: string; request_id: string };
        if (d.org_id !== orgId || d.request_id !== id) return null;
        const req = await session.from("esign_requests").select("order_number, provider_mode").eq("org_id", orgId).eq("id", id).maybeSingle();
        if (req.error || !req.data) return null;
        const r = req.data as { order_number: string; provider_mode: "test" | "live" };
        return { storagePath: d.storage_path, sha256: d.sha256, byteSize: d.byte_size, orderNumber: r.order_number, providerMode: r.provider_mode };
      },
      async fetchObject(path) {
        const { data, error } = await db.storage.from(ESIGN_BUCKET).download(path);
        if (error || !data) return null;
        return new Uint8Array(await (data as Blob).arrayBuffer());
      },
      sha256: (b) => createHash("sha256").update(b).digest("hex"),
      allow: (userId) => throttle("download_user", userId),
      log,
    },
    { orgId: current.orgId, userId: current.userId, requestId, kind },
  );
}
