import "server-only";
// The two Manager governance acts on a quotation: approving its commercial values and extending an issued quotation's validity. Both append a record (who, when, what) to the
// existing append-only company-profile row; nothing issued, sealed or priced is changed. The CALLER authorises (Manager) and writes the activity-log entry.
import type { createServiceRoleClient } from "@/supabase/server";
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { currentDocumentOf, effectiveValidUntil, expiredOn, sastDate, type ValidityExtension } from "@/lib/newquip-portal/validity";
import { loadQuote, type QuoteRecord } from "./quote-store";
import { evaluationContext } from "./context";
import { appendGovernance, latestGovernance, latestProfile, listDocuments, printedProfile, type StoredDocument } from "./document-store";
import { applyDemoTerms } from "./demo-terms";
import { pocDocumentMarked } from "./poc-presentation";
import { listResponses, listReviews, standingOf } from "./acceptance";
import { basisOfBaseline, classifyReadiness, type ApprovalRecord, type ReadinessBasis, type ReadinessItem, type ReadinessKey } from "./commercial-readiness";

type Db = ReturnType<typeof createServiceRoleClient>;
export interface Who { email: string; ownerEmail?: string | null }

function basisOfQuote(q: QuoteRecord): ReadinessBasis {
  if (q.state === "MANAGER_APPROVED_FINAL" && q.accepted_baseline) return basisOfBaseline(q.accepted_baseline);
  const budget = evaluateDraft(q.draft, { ...evaluationContext(true), provisionalPackages: true, budgetAsOf: new Date().toISOString().slice(0, 10) }).budget;
  const lines = (budget?.lines ?? []).filter((l) => l.status === "priced").map((l) => ({ itemKey: l.itemKey, sku: l.sku, pricedBy: l.pricedBy, note: l.reason, components: l.components, quantity: l.quantity, unitPriceExVat: l.unitPrice }));
  return { lines, charges: q.draft.estimator.charges, pricing: q.draft.estimator.pricing };
}

const liveRealDocument = async (db: Db, orgId: string, q: QuoteRecord): Promise<StoredDocument | null> => {
  const d = currentDocumentOf(await listDocuments(db, orgId, q.id));
  return d && d.revision === q.revision && d.baseline_hash === q.baseline_hash && d.content.testOnly !== true ? d : null;
};

export interface ReadinessView { items: ReadinessItem[]; demonstration: boolean; approvals: ApprovalRecord[] }

export async function readinessFor(db: Db, orgId: string, quoteId: string, env: Record<string, string | undefined>): Promise<ReadinessView> {
  const q = await loadQuote(db, orgId, quoteId);
  if (!q) throw new Error("Quote not found.");
  const { approvals, extensions } = await latestGovernance(db, orgId);
  const stored = (await latestProfile(db, orgId))?.profile ?? null;
  const marked = pocDocumentMarked(q, orgId, env);
  let profile = stored ? applyDemoTerms(stored, orgId, q.quote_ref, marked) : null;
  const demonstration = profile !== stored;
  // Once the printed validity date has passed no new version can be issued, so what can still go out is the issued document: classify ITS printed company details.
  const doc = q.state === "MANAGER_APPROVED_FINAL" ? await liveRealDocument(db, orgId, q) : null;
  if (doc && expiredOn(doc.content.quote.validUntil, sastDate()) && !expiredOn(effectiveValidUntil(doc, extensions), sastDate())) profile = printedProfile(doc);
  return { items: classifyReadiness({ quoteId, basis: basisOfQuote(q), profile, approvals, demonstration }), demonstration, approvals };
}

/** `shown` is exactly what the Manager saw; if anything changed since, nothing is recorded. Only Provisional values can be approved: Test and Missing never can. */
export async function approveReadiness(db: Db, orgId: string, quoteId: string, who: Who, shown: ReadonlyArray<{ key: ReadinessKey; values: string[] }>, env: Record<string, string | undefined>): Promise<ApprovalRecord[]> {
  const q = await loadQuote(db, orgId, quoteId);
  if (!q) throw new Error("Quote not found.");
  const view = await readinessFor(db, orgId, quoteId, env);
  if (!shown.length) throw new Error("There is nothing to approve.");
  const at = new Date().toISOString();
  const records = shown.map((s) => {
    const now = view.items.find((i) => i.key === s.key);
    if (!now || (now.status !== "provisional" && now.status !== "approved") || [...now.values].sort().join() !== [...s.values].sort().join()) throw new Error("The commercial values changed, or cannot be approved. Reload and check them again; nothing was approved.");
    return { item: now.key, values: now.values, by: who.email, ownerEmail: who.ownerEmail ?? null, at, quoteRef: q.quote_ref } satisfies ApprovalRecord;
  });
  await appendGovernance(db, orgId, "commercialApprovals", records, who.email);
  return records;
}

const realDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export async function extendValidity(db: Db, orgId: string, quoteId: string, who: Who, input: { until: string; reason: string }): Promise<ValidityExtension> {
  const q = await loadQuote(db, orgId, quoteId);
  if (!q) throw new Error("Quote not found.");
  if (q.state !== "MANAGER_APPROVED_FINAL") throw new Error("Only an approved, issued quotation has a validity date to extend.");
  const doc = currentDocumentOf(await listDocuments(db, orgId, quoteId));
  if (!doc || doc.revision !== q.revision || doc.baseline_hash !== q.baseline_hash) throw new Error("Issue the quotation first: there is no current document to extend.");
  const [responses, reviews] = await Promise.all([listResponses(db, orgId, quoteId), listReviews(db, orgId, quoteId)]);
  if (responses.some((r) => r.response === "ACCEPTED" && standingOf(r, reviews) !== "REJECTED")) throw new Error("The customer has already accepted (or an acceptance is awaiting verification); there is nothing to extend.");
  const previousUntil = effectiveValidUntil(doc, (await latestGovernance(db, orgId)).extensions);
  if (!previousUntil) throw new Error("This document has no validity date.");
  const until = (input.until ?? "").trim(); const reason = (input.reason ?? "").trim(); const today = sastDate();
  if (!realDate(until)) throw new Error("Enter a real date (YYYY-MM-DD).");
  if (until < today || until <= previousUntil) throw new Error(`The new date must be today or later, and after ${previousUntil}.`);
  if (until > sastDate(new Date(Date.now() + 365 * 86_400_000))) throw new Error("The new date cannot be more than 365 days ahead.");
  if (reason.length < 5 || reason.length > 500) throw new Error("Give the reason for the extension (5 to 500 characters).");
  const record: ValidityExtension = { documentId: doc.id, until, previousUntil, reason, by: who.email, ownerEmail: who.ownerEmail ?? null, at: new Date().toISOString() };
  await appendGovernance(db, orgId, "validityExtensions", [record], who.email);
  return record;
}
