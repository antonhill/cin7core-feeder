import "server-only";
// How the public portal reaches the database. Two sources behind one interface, so the business rules in store.ts are written once:
//   * "service" (today's default): the existing table queries through the service-role client. Behaviour is exactly what it was.
//   * "rpc": three token-verified functions (migration 0147) called with the PUBLIC anon key. The portal then needs no table access at all: each call authenticates by the hash of the
//     emailed secret, is scoped by that link to one organisation and one quotation, and returns or writes only the listed columns. Selected ONLY by NEWQUIP_PORTAL_DB_MODE=rpc exactly.
// The stored PDF is the one thing neither source can serve without Storage access (see readTokenDocument); that part of the portal still needs a storage-capable client.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { createServiceRoleClient } from "@/supabase/server";
import type { CustomerDocumentModel } from "@/lib/newquip-quotes/customer-document";
import { buildResponseNotifications, type NotifyParams } from "./notify";
import { deploymentOrigin } from "@/lib/approvals/email-policy";
import { sameHash, type StoredLink, type StoredResponse, type StoredReview } from "./core";

type Db = ReturnType<typeof createServiceRoleClient>;
export interface PortalDoc { id: string; org_id: string; quote_id: string; quote_ref: string; revision: number; baseline_hash: string; content_hash: string; storage_path: string; content: CustomerDocumentModel }
export interface PortalQuote { id: string; state: string; baseline_hash: string | null; revision: number | null; created_by_email: string | null; handoff_by_email: string | null }
export interface LinkRest { quote: PortalQuote | null; docs: PortalDoc[]; responses: StoredResponse[]; reviews: StoredReview[]; evidence: Map<string, number> }
/** `link` is what the secret authenticated; `rest` loads the quotation's state (lazily for the service source, already in hand for rpc). */
export interface LinkBundle { link: StoredLink; rest(): Promise<LinkRest> }

export interface RecordInput { response: Record<string, unknown>; activity: { actor_email: string; summary: string; detail: unknown }; notify: Omit<NotifyParams, "response"> }
export type RecordResult = { ok: true; response: StoredResponse } | { ok: false; reason: "USED" | "UNAVAILABLE" };

export interface PortalSource {
  readonly mode: "service" | "rpc";
  /** null = no such link for this secret (indistinguishable from a wrong secret); "UNAVAILABLE" = the store failed (never mislabelled as an invalid link). */
  linkBundle(linkId: string, secretHash: string): Promise<LinkBundle | null | "UNAVAILABLE">;
  /** The latest company-profile JSON of the organisation (validity extensions live there). null when unavailable. */
  profileOf(orgId: string): Promise<unknown>;
  noteFailedAttempt(link: StoredLink, secretHash: string): Promise<void>;
  record(link: StoredLink, secretHash: string, env: string, input: RecordInput): Promise<RecordResult>;
  /** The issued PDF of the document the link is bound to, or null when it cannot be read. The service source reads Storage (today's behaviour); the rpc source reads the database copy of migration 0148. */
  readPdf(link: StoredLink, secretHash: string, doc: { id: string; storage_path: string }): Promise<Uint8Array | null>;
}

export const PDF_BUCKET = "newquip-quote-documents";

export const portalDbMode = (env: Readonly<Record<string, string | undefined>>): "service" | "rpc" => (env.NEWQUIP_PORTAL_DB_MODE === "rpc" ? "rpc" : "service");

/** An anon-key client for the portal in rpc mode. The key is the PUBLIC one; it can do nothing but call the granted functions. */
export function createPortalRpcClient(env: Readonly<Record<string, string | undefined>> = process.env): SupabaseClient {
  const url = env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL; const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Set SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY");
  return createClient(url, key, { auth: { persistSession: false } });
}

const emptyRest = (): LinkRest => ({ quote: null, docs: [], responses: [], reviews: [], evidence: new Map() });

/** Today's behaviour, unchanged: direct queries through the service-role client. */
export function serviceSource(db: Db, record: (link: StoredLink, input: RecordInput) => Promise<RecordResult>, onFailure: (where: string, e: { message?: string; code?: string; status?: number }) => void = () => undefined): PortalSource {
  return {
    mode: "service",
    async linkBundle(linkId, secretHash) {
      const r = await db.from("newquip_response_links").select("*").eq("id", linkId).maybeSingle();
      if (r.error) { onFailure("link lookup", r.error as { message?: string; code?: string; status?: number }); return "UNAVAILABLE"; }
      const link = r.data as StoredLink | null;
      // A wrong secret is indistinguishable from an unknown link (same answer, same work).
      if (!link || !sameHash(link.token_hash, secretHash)) return null;
      return { link, rest: () => serviceRest(db, link) };
    },
    async profileOf(orgId) {
      const r = await db.from("newquip_company_profiles").select("profile").eq("org_id", orgId).order("version", { ascending: false }).limit(1);
      return ((r.data ?? []) as Array<{ profile: unknown }>)[0]?.profile ?? null;
    },
    async noteFailedAttempt(link) {
      await db.from("newquip_response_links").update({ attempts: link.attempts + 1 }).eq("org_id", link.org_id).eq("id", link.id).eq("attempts", link.attempts);
    },
    record: (_l, _s, _e, input) => record(_l, input),
    async readPdf(_l, _s, doc) {
      const dl = await db.storage.from(PDF_BUCKET).download(doc.storage_path);
      return dl.error || !dl.data ? null : new Uint8Array(await dl.data.arrayBuffer());
    },
  };
}
async function serviceRest(db: Db, link: StoredLink): Promise<LinkRest> {
  const qr = await db.from("newquip_quotes").select("id, state, baseline_hash, revision, created_by_email, handoff_by_email").eq("org_id", link.org_id).eq("id", link.quote_id).maybeSingle();
  const dr = await db.from("newquip_quote_documents").select("id, org_id, quote_id, quote_ref, revision, baseline_hash, content_hash, storage_path, content").eq("org_id", link.org_id).eq("quote_id", link.quote_id).order("version", { ascending: false });
  const [rs, rv, ev] = await Promise.all([
    db.from("newquip_quote_responses").select("*").eq("org_id", link.org_id).eq("quote_id", link.quote_id),
    db.from("newquip_response_reviews").select("*").eq("org_id", link.org_id).eq("quote_id", link.quote_id),
    db.from("newquip_response_evidence").select("response_id").eq("org_id", link.org_id).eq("quote_id", link.quote_id),
  ]);
  const evidence = new Map<string, number>(); for (const e of (ev.data ?? []) as Array<{ response_id: string }>) evidence.set(e.response_id, (evidence.get(e.response_id) ?? 0) + 1);
  return { quote: (qr.data as PortalQuote | null) ?? null, docs: (dr.data ?? []) as PortalDoc[], responses: (rs.data ?? []) as StoredResponse[], reviews: (rv.data ?? []) as StoredReview[], evidence };
}

/** Migration 0147: the three token-verified functions, called with the anon key. */
export function rpcSource(client: Pick<SupabaseClient, "rpc">, log: (where: string, e: { message?: string; code?: string } | null) => void = () => undefined): PortalSource {
  const profiles = new Map<string, unknown>();
  return {
    mode: "rpc",
    async linkBundle(linkId, secretHash) {
      const r = await client.rpc("portal_link_bundle", { p_link_id: linkId, p_secret_hash: secretHash });
      if (r.error) { log("portal_link_bundle", r.error); return "UNAVAILABLE"; }
      const b = r.data as null | { link: Omit<StoredLink, "token_hash">; quote: PortalQuote | null; docs: PortalDoc[]; responses: StoredResponse[]; reviews: StoredReview[]; evidence: string[]; profile: unknown };
      if (!b || !b.link) return null;
      const link = { ...b.link, token_hash: secretHash } as StoredLink; // the function authenticated this hash, so it IS the link's hash
      profiles.set(link.org_id, b.profile ?? null);
      const evidence = new Map<string, number>(); for (const id of b.evidence ?? []) evidence.set(id, (evidence.get(id) ?? 0) + 1);
      return { link, rest: async () => ({ ...emptyRest(), quote: b.quote ?? null, docs: b.docs ?? [], responses: b.responses ?? [], reviews: b.reviews ?? [], evidence }) };
    },
    async profileOf(orgId) { return profiles.get(orgId) ?? null; },
    async noteFailedAttempt(link, secretHash) { await client.rpc("portal_note_failed_attempt", { p_link_id: link.id, p_secret_hash: secretHash }); },
    async record(link, secretHash, env, input) {
      // The database function decides recipients, audit text, kind, dedupe keys and the environment tag itself; it takes only the event name and the human-readable text.
      const built = buildResponseNotifications({ ...input.notify, response: { ...input.response, created_at: new Date().toISOString() } as unknown as StoredResponse }, null);
      const r = await client.rpc("portal_record_response", { p_link_id: link.id, p_secret_hash: secretHash, p_env: env, p_response: input.response, p_notification: { event: input.notify.event, subject: built.subject, body: built.body } });
      if (r.error) {
        if (/duplicate key|unique/i.test(r.error.message ?? "") || r.error.code === "23505") return { ok: false, reason: "USED" };
        log("portal_record_response", r.error); return { ok: false, reason: "UNAVAILABLE" };
      }
      return { ok: true, response: r.data as StoredResponse };
    },
    async readPdf(link, secretHash) {
      const r = await client.rpc("portal_link_pdf", { p_link_id: link.id, p_secret_hash: secretHash, p_env: link.environment });
      if (r.error) { log("portal_link_pdf", r.error); return null; }
      const b64 = (r.data as { b64?: string } | null)?.b64;
      return typeof b64 === "string" ? new Uint8Array(Buffer.from(b64, "base64")) : null;
    },
  };
}
