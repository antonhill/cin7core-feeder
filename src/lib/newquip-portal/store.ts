import "server-only";
// The PUBLIC side of a customer response, with a deliberately small dependency surface (this is what the separately deployed customer portal runs): it reads only the tables it needs
// and imports no costing, project, Cin7, estimator or shell code. The emailed token is validated against everything it is bound to; loading the page records nothing, and a response
// is recorded only by the explicit submit. Possession of a link does not prove authority to sign: an ACCEPTANCE needs the respondent's name, company, email, an explicit authority
// confirmation and an explicit acceptance of the identified revision, and then WAITS for internal verification (Customer Acceptance, Stage 5). Nothing here creates a project or a
// Cin7 Sale, and nothing is written to Cin7.
import { createHash, randomUUID } from "node:crypto";
import type { createServiceRoleClient } from "@/supabase/server";
import { buildResponseNotifications, queueResponseNotifications } from "./notify";
import { portalDbMode, serviceSource, type PortalDoc, type PortalQuote, type PortalSource, type RecordInput, type RecordResult } from "./source";
import { deploymentOrigin } from "@/lib/approvals/email-policy";
import { redactSecrets } from "@/lib/audit-safety";
import {
  FAILURE_MESSAGE, MAX_LINK_ATTEMPTS, countsAsAcceptance, environmentOf, isValidEmail, parseToken, sameHash, sha, standingOf,
  type CustomerResponse, type LinkEnv, type LinkFailure, type StoredLink, type StoredResponse, type StoredReview,
} from "./core";
import { effectiveValidUntil, isCurrentDocument, expiredOn, extensionsOf, sastDate } from "./validity";

type Db = ReturnType<typeof createServiceRoleClient>;
const BUCKET = "newquip-quote-documents";
/** A database/credential failure is NOT an invalid link: an unknown token returns no error and no row. Logged without the token, the key or any row data (status/code/message are Supabase's own safe error fields). */
export function noteStoreFailure(where: string, e: { message?: string; code?: string; status?: number } | null | undefined): void {
  console.error(`[newquip-portal] ${where} failed: status=${e?.status ?? "?"} code=${e?.code ?? "?"} message=${String(e?.message ?? "").slice(0, 160)}`);
}

export type Resolved = { ok: true; link: StoredLink; doc: PortalDoc; quote: PortalQuote } | { ok: false; reason: LinkFailure; link?: StoredLink };

/** The default source: today's direct, service-role queries (the original behaviour). */
const defaultSource = (db: Db): PortalSource => serviceSource(db, (link, input) => recordWithService(db, link, input), noteStoreFailure);

/** Counts a failed submission against the link (compare-and-set in the service source, so concurrent failures cannot undercount below the truth by more than one). */
export async function noteFailedAttempt(db: Db, link: StoredLink, src: PortalSource = defaultSource(db), secretHash = link.token_hash): Promise<void> {
  await src.noteFailedAttempt(link, secretHash);
}

/** Validates a presented token against everything it is bound to. Never records anything. */
export async function resolveLink(db: Db, rawToken: string, env: LinkEnv, now = new Date(), src: PortalSource = defaultSource(db)): Promise<Resolved> {
  const t = parseToken(rawToken);
  if (!t) return { ok: false, reason: "INVALID" };
  // A wrong secret is indistinguishable from an unknown link (same answer, same work) and NEVER changes the link: otherwise anyone who knows only the link id could burn its attempt
  // allowance and lock the real customer out. The attempt counter below counts only the holder of the valid token (their own invalid form input).
  const got = await src.linkBundle(t.id, sha(t.secret));
  if (got === "UNAVAILABLE") return { ok: false, reason: "UNAVAILABLE" }; // fail closed, but never mislabel as an invalid link
  if (!got) return { ok: false, reason: "INVALID" };
  const link = got.link;
  if (link.environment !== environmentOf(env)) return { ok: false, reason: "INVALID", link }; // a Preview link means nothing in Production, and vice versa
  if (link.attempts >= MAX_LINK_ATTEMPTS) return { ok: false, reason: "LOCKED", link };
  if (link.revoked_at) return { ok: false, reason: "REVOKED", link };
  if (new Date(link.expires_at).getTime() <= now.getTime()) return { ok: false, reason: "EXPIRED", link };
  const { quote: q, docs, responses, reviews, evidence: counts } = await got.rest();
  if (!q || q.state !== "MANAGER_APPROVED_FINAL" || !q.baseline_hash) return { ok: false, reason: "SUPERSEDED", link };
  const doc = docs.find((d) => d.id === link.document_id && isCurrentDocument(docs, d.id));
  if (!doc || doc.content_hash !== link.document_hash || doc.revision !== link.revision || q.revision !== link.revision || q.baseline_hash !== link.baseline_hash || doc.baseline_hash !== link.baseline_hash) {
    return { ok: false, reason: "SUPERSEDED", link };
  }
  if (responses.some((x) => x.link_id === link.id)) return { ok: false, reason: "USED", link };
  if (responses.some((x) => countsAsAcceptance(x, reviews, counts))) return { ok: false, reason: "ALREADY_ACCEPTED", link };
  if (responses.some((x) => x.document_id === doc.id && x.response === "ACCEPTED" && standingOf(x, reviews, counts) === "PENDING_VERIFICATION")) return { ok: false, reason: "PENDING_VERIFICATION", link };
  return { ok: true, link, doc, quote: q };
}

/** The issued PDF a valid token is bound to, re-verified against the SHA-256 recorded at issue (a tampered or substituted file is refused). */
export async function readTokenDocument(db: Db, rawToken: string, env: LinkEnv, src: PortalSource = defaultSource(db)): Promise<{ ok: true; bytes: Uint8Array; fileName: string } | { ok: false }> {
  // `db` is used here ONLY for the stored file (Storage); the link, quotation and document are read through `src`.
  const r = await resolveLink(db, rawToken, env, new Date(), src);
  if (!r.ok) return { ok: false }; // every failure shows nothing
  const dl = await db.storage.from(BUCKET).download(r.doc.storage_path);
  if (dl.error || !dl.data) return { ok: false };
  const bytes = new Uint8Array(await dl.data.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== r.doc.content_hash) return { ok: false };
  return { ok: true, bytes, fileName: `${r.doc.quote_ref}-r${r.doc.revision}.pdf` };
}

/** The service-role implementation of recording one response (the original behaviour): the response row, its audit entry, then the best-effort notifications. */
async function recordWithService(db: Db, link: StoredLink, input: RecordInput): Promise<RecordResult> {
  const ins = await db.from("newquip_quote_responses").insert({ ...input.response, org_id: link.org_id, quote_id: link.quote_id }).select("*").single();
  if (ins.error || !ins.data) {
    if (/duplicate key|unique/i.test(ins.error?.message ?? "")) return { ok: false, reason: "USED" };
    return { ok: false, reason: "UNAVAILABLE" };
  }
  const response = ins.data as StoredResponse;
  await db.from("activity_log").insert({
    org_id: link.org_id, instance_id: null, actor_user_id: null, actor_email: input.activity.actor_email, action: `newquip.customer_link_${response.response.toLowerCase()}`,
    summary: input.activity.summary, detail: input.activity.detail,
  });
  await queueResponseNotifications(db, { ...input.notify, response }).catch(() => undefined);
  return { ok: true, response };
}

export interface PublicQuotation {
  quoteRef: string; revision: number; customerName: string; companyName: string; companyLegalName: string;
  currency: "ZAR"; subtotalExVat: number; vat: number; totalIncVat: number; validUntil: string; issuedOn: string;
  schedule: Array<{ name: string; percent: number; amountExVat: number }>; actions: CustomerResponse[]; /** UAT TEST document: the page shows a clear banner. */ testOnly?: boolean;
  /** Past its validity date: it can no longer be accepted. */ expired?: boolean;
}
export type PublicResult<T> = { ok: true; data: T } | { ok: false; reason: LinkFailure | "INVALID_INPUT" | "RATE_LIMITED"; error: string };

/** The validity that applies to this document now: the printed date, or a Manager's recorded extension (only that list is read from the profile row). A failed read extends nothing. */
async function validUntilOf(src: PortalSource, orgId: string, doc: PortalDoc): Promise<string | null> {
  return effectiveValidUntil(doc, extensionsOf(await src.profileOf(orgId)));
}

/** What the customer sees: ONLY the customer-facing model of the issued document (the same model the PDF is rendered from). No internal cost, margin, supplier or approval data exists in it. */
export async function loadPublicQuotation(db: Db, token: string, env: LinkEnv, now = new Date(), src: PortalSource = defaultSource(db)): Promise<PublicResult<PublicQuotation>> {
  const r = await resolveLink(db, token, env, now, src);
  if (!r.ok) return { ok: false, reason: r.reason, error: FAILURE_MESSAGE[r.reason] };
  const m = r.doc.content;
  const validUntil = await validUntilOf(src, r.link.org_id, r.doc);
  const expired = expiredOn(validUntil, sastDate(now));
  return { ok: true, data: {
    quoteRef: r.doc.quote_ref, revision: r.doc.revision, customerName: m.customer.name, companyName: m.company.brandName, companyLegalName: m.company.legalName, currency: m.currency,
    subtotalExVat: m.totals.subtotalExVat, vat: m.totals.vat, totalIncVat: m.totals.totalIncVat, validUntil: validUntil ?? m.quote.validUntil, ...(expired ? { expired: true } : {}), issuedOn: m.quote.issuedOn,
    schedule: m.paymentSchedule.map((s) => ({ name: s.name, percent: s.percent, amountExVat: s.amountExVat })), actions: expired ? r.link.allowed_actions.filter((a) => a !== "ACCEPTED") : r.link.allowed_actions, ...(m.testOnly === true ? { testOnly: true } : {}),
  } };
}

export interface PublicSubmit {
  token: string; action: CustomerResponse; fullName: string; company: string; email: string;
  authorityConfirmed: boolean; revisionConfirmed: boolean; /** the revision number the page displayed, echoed back */ revision: number; reason: string;
}
const clean = (s: unknown, max: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Records the customer's response. Re-validates the token, the document and the quotation state AT SUBMISSION. */
export async function submitPublicResponse(db: Db, input: PublicSubmit, ctx: { ip: string; env: LinkEnv; now?: Date; baseEnv?: Record<string, string | undefined>; src?: PortalSource }): Promise<PublicResult<{ action: CustomerResponse; quoteRef: string; revision: number; submittedAt: string }>> {
  const now = ctx.now ?? new Date();
  const src = ctx.src ?? defaultSource(db);
  const r = await resolveLink(db, input.token, ctx.env, now, src);
  if (!r.ok) return { ok: false, reason: r.reason, error: FAILURE_MESSAGE[r.reason] };
  const { link, doc, quote } = r;
  const bad = async (error: string): Promise<PublicResult<never>> => { await noteFailedAttempt(db, link, src, sha(parseToken(input.token)!.secret)); return { ok: false, reason: "INVALID_INPUT", error }; };
  if (!link.allowed_actions.includes(input.action)) return bad("That response is not available for this link.");
  if (input.action === "ACCEPTED") { // not the customer's mistake, so it does not count against the link
    const validUntil = await validUntilOf(src, link.org_id, doc);
    if (expiredOn(validUntil, sastDate(now))) return { ok: false, reason: "INVALID_INPUT", error: `This quotation was valid until ${validUntil} and can no longer be accepted. Please contact the sender.` };
  }
  const fullName = clean(input.fullName, 120); const company = clean(input.company, 160); const email = clean(input.email, 254).toLowerCase(); const reason = clean(input.reason, 1500);
  if (fullName.length < 2) return bad("Enter your full name.");
  if (company.length < 2) return bad("Enter the company you are responding for.");
  if (!isValidEmail(email)) return bad("Enter a valid email address.");
  if (input.revision !== doc.revision) return bad("This page is out of date. Please reload it from the link in your email.");
  if (input.action === "ACCEPTED") {
    if (!input.revisionConfirmed) return bad(`Please confirm that you accept quotation ${doc.quote_ref}, revision ${doc.revision}.`);
    if (!input.authorityConfirmed) return bad("Please confirm that you are authorised to accept this quotation on behalf of the customer.");
  } else if (reason.length < 3) return bad(input.action === "DECLINED" ? "Please tell us why you are declining." : "Please describe the changes you would like.");

  // The explicit statement the customer agreed to is preserved verbatim with the acceptance (the online acceptance is itself the evidence; no separate upload is required).
  const statement = input.action === "ACCEPTED"
    ? `${fullName} (${company}, ${email}) accepted quotation ${doc.quote_ref}, revision ${doc.revision} (document ${doc.id}, SHA-256 ${doc.content_hash}) and confirmed being authorised to accept it on behalf of the customer.${reason ? ` Comment: ${reason}` : ""}`
    : reason;
  const originHint = createHash("sha256").update(`${ctx.ip}|${link.id}`).digest("hex").slice(0, 12); // pseudonymous: no raw IP address is stored
  const responseId = randomUUID();
  const event = input.action === "ACCEPTED" ? "ACCEPTED_PENDING" : input.action === "DECLINED" ? "DECLINED" : "CHANGES_REQUESTED";
  // Queue only (no email provider here): the in-app notification is immediate, the email row waits in the internal outbox. The link target is the INTERNAL Toolbox, set explicitly.
  const internalBaseUrl = ((ctx.baseEnv ?? process.env).NEWQUIP_INTERNAL_APP_URL ?? "").trim() || null;
  const recorded = await src.record(link, sha(parseToken(input.token)!.secret), environmentOf(ctx.env), {
    response: {
      id: responseId, org_id: link.org_id, quote_id: link.quote_id, document_id: doc.id, response: input.action, contact_name: fullName, responded_on: sastDate(now),
      evidence_ref: "Customer response link", note: statement, recorded_by_email: email, recorded_by_owner_email: null,
      origin: "CUSTOMER_LINK", link_id: link.id, contact_email: email, contact_source: "CUSTOMER_PROVIDED", contact_company: company, authority_confirmed: input.action === "ACCEPTED" ? true : false,
      document_hash: doc.content_hash, origin_hint: originHint,
    },
    activity: {
      actor_email: `Customer response link (${email})`,
      summary: `A customer responded through the emailed link: ${input.action} (recorded for internal verification; no project or Cin7 Sale is created)`,
      detail: redactSecrets({ quoteId: link.quote_id, responseId, linkId: link.id, documentId: doc.id, documentHash: doc.content_hash, revision: doc.revision, origin: "CUSTOMER_LINK", originHint, tokenValidation: "VALID", environment: environmentOf(ctx.env), linkExpiresAt: link.expires_at, submittedAt: now.toISOString() }),
    },
    notify: {
      orgId: link.org_id, quoteId: link.quote_id, quoteRef: doc.quote_ref, customerName: doc.content.customer.name, event,
      recipients: [link.created_by_email, quote.handoff_by_email, quote.created_by_email], reason: input.action === "ACCEPTED" ? null : reason, internalBaseUrl,
    },
  });
  if (!recorded.ok) return { ok: false, reason: recorded.reason, error: FAILURE_MESSAGE[recorded.reason] };
  return { ok: true, data: { action: input.action, quoteRef: doc.quote_ref, revision: doc.revision, submittedAt: now.toISOString() } };
}

