import "server-only";
import type { createServiceRoleClient } from "@/supabase/server";
import { hashOf } from "@/newquip/quote/baseline";
import type { QuoteDraft } from "@/newquip/grower/draft";
import type { AutoPriceFlag, EstimatorPricing } from "@/newquip/pricing/estimator/types";
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { evaluationContext } from "./context";
import { applyCostVerification, changedUnits, conflictMessage, emptySubmission, mergePricing, canEnterPricingInputs, submissionFrom, type PricingConflict, applyManualEvidence, applyPricingSubmission, applyRateAttestation, disablePricing, selectRuleVersion, type ApplyResult, type AttestItem, type EvidenceItem, type PricingChange, type PricingSubmission, type RevisionKind, type VerifyItem, type Viewer } from "@/newquip/pricing/estimator";
import { loadQuote, type QuoteRecord } from "./quote-store";
import { verifyStoredPin } from "@/lib/newquip-builder/template-store";

// IMMUTABLE ESTIMATOR PRICING REVISIONS (NQ-008B Phase 2, migration 0126). The change and its revision are ONE database transaction (newquip_apply_pricing_revision): a pricing
// change either records who/when/why/rule-version/previous/new or does not happen. Until the migration is applied the function is absent: nothing is written and the caller is
// told so (fail closed: pricing is never changed without its revision).

type Db = ReturnType<typeof createServiceRoleClient>;
const NOT_AVAILABLE = "Estimator pricing revisions are not available yet (database migration pending).";
const notAvailable = (m: string | undefined): boolean => /newquip_(apply_pricing_revision|pricing_revisions)/i.test(m ?? "") && /does not exist|schema cache|could not find the (table|function)|PGRST20[24]/i.test(m ?? "");

export interface PricingRevisionRow {
  id: string; seq: number; quoteRevision: number; kind: RevisionKind; ruleVersion: string; reason: string;
  changes: PricingChange[]; changedBy: string; at: string; newPricingHash: string;
}

export async function listPricingRevisions(db: Db, orgId: string, quoteId: string): Promise<PricingRevisionRow[]> {
  const r = await db.from("newquip_pricing_revisions").select("*").eq("org_id", orgId).eq("quote_id", quoteId).order("seq", { ascending: true });
  if (r.error) { if (notAvailable(r.error.message)) return []; throw new Error(r.error.message); }
  return ((r.data ?? []) as Array<Record<string, unknown>>).map((x) => ({
    id: String(x.id), seq: Number(x.seq), quoteRevision: Number(x.quote_revision), kind: x.kind as RevisionKind, ruleVersion: String(x.rule_version), reason: String(x.reason),
    changes: (x.changes as PricingChange[]) ?? [], changedBy: String(x.changed_by_email), at: String(x.created_at), newPricingHash: String(x.new_pricing_hash),
  }));
}

export interface ApplyOutcome { ok: true; seq: number; kind: RevisionKind; changes: PricingChange[]; draftHash: string }
export type ApplyFailure = { ok: false; errors: string[]; /** Present when the save was refused because the stored pricing changed since the submission's base (nothing was written). */ conflicts?: PricingConflict[] };

type Built = { res: Extract<ApplyResult, { ok: true }>; reason: string } | ApplyFailure;

/** ONE persistence path for every pricing change (an edit, a switch-off, an independent cost verification): load, build, then the atomic revision + draft write. */
async function persist(db: Db, orgId: string, quoteId: string, email: string, build: (q: QuoteRecord) => Built): Promise<ApplyOutcome | ApplyFailure> {
  const q = await loadQuote(db, orgId, quoteId);
  if (!q) return { ok: false, errors: ["Quote not found."] };
  if (q.state === "MANAGER_APPROVED_FINAL") return { ok: false, errors: ["The quotation is approved: its pricing is frozen and cannot be changed."] };
  // A pricing write derives figures (and evidence bindings) from the quotation's evaluation, which for a pinned quotation runs from its frozen rule set: re-verify the pin first (fail closed, nothing written).
  try { await verifyStoredPin(db, orgId, { templateVersionId: q.template_version_id, pin: q.draft.estimator.pinnedTemplate }); } catch (e) { return { ok: false, errors: [e instanceof Error ? e.message : "The pinned template could not be verified."] }; }
  const prior = q.draft.estimator.pricing;
  const built = build(q);
  if ("errors" in built) return built;
  const { res, reason } = built;
  const history = await listPricingRevisions(db, orgId, quoteId);
  const expectedSeq = history.length ? history[history.length - 1].seq : 0;
  const newDraft: QuoteDraft = structuredClone(q.draft);
  if (res.next) newDraft.estimator.pricing = res.next; else delete newDraft.estimator.pricing;
  const newHash = hashOf(newDraft);
  const r = await db.rpc("newquip_apply_pricing_revision", {
    p_org: orgId, p_quote: quoteId, p_expected_seq: expectedSeq, p_expected_draft_hash: q.draft_hash,
    p_new_draft: newDraft, p_new_draft_hash: newHash, p_kind: res.kind, p_reason: reason.trim(), p_rule_version: (res.next ?? prior)!.ruleVersionId,
    p_previous_pricing: prior ?? null, p_new_pricing: res.next, p_changes: res.changes, p_new_pricing_hash: hashOf(res.next ?? { disabled: true }), p_changed_by: email,
  });
  if (r.error) {
    if (/pricing_conflict/i.test(r.error.message)) return { ok: false, errors: ["The quotation or its pricing changed while you were editing; refresh and try again."] };
    if (notAvailable(r.error.message)) return { ok: false, errors: [NOT_AVAILABLE] };
    // Anything else is an unexpected database error: it is logged for the operator, never echoed to the browser.
    console.error("newquip pricing revision failed:", r.error.message);
    return { ok: false, errors: ["The pricing change could not be saved and nothing was changed. Please try again."] };
  }
  return { ok: true, seq: expectedSeq + 1, kind: res.kind, changes: res.changes, draftHash: newHash };
}

/** Validate, stamp and persist one authorised pricing change as an immutable revision. `submission` null = switch the model off. */
export function applyEstimatorPricing(
  db: Db, orgId: string, quoteId: string, viewer: Viewer, email: string, submission: PricingSubmission | null, reason: string, nowIso: string = new Date().toISOString(), base?: PricingSubmission | null,
  /** Optional precondition judged against the quotation as loaded INSIDE the write (fresh, not what the caller read earlier): a non-null message refuses the whole change and nothing is written. */
  guard?: (q: QuoteRecord) => string | null,
  /** Server-side automatic pricing only: the specific reasons it could not price a SKU (never from a browser). */
  autoFlags?: Record<string, AutoPriceFlag | undefined>,
): Promise<ApplyOutcome | ApplyFailure> {
  return persist(db, orgId, quoteId, email, (q) => {
    const refused = guard?.(q) ?? null;
    if (refused) return { ok: false, errors: [refused] };
    const prior = q.draft.estimator.pricing;
    // NO SILENT OVERWRITE. When the caller says what its edits were based on (`base`; null = pricing was off), the submission is merged field by field onto what is stored NOW: fields the user did
    // not touch take the current stored values, and a field both sides changed differently refuses the whole save (nothing written). Without a base the submission is applied as it always was.
    // A SWITCH-OFF is conflict-aware too: refused when the stored pricing is no longer what the user saw.
    // A null base means "pricing was OFF when loaded": switching off pricing that is ON now is therefore stale. (An undefined base never reaches here from the actions: it is refused there.)
    // Concurrent Manager verifications / attestations / evidence are deliberately not conflicts: a switch-off discards them with the pricing.
    if (!submission && base !== undefined && prior && canEnterPricingInputs(viewer)) {
      if (base === null || changedUnits(base, submissionFrom(prior)).length > 0) return { ok: false, errors: ["The supplier pricing was switched on or changed since you loaded it, so it was not switched off. Nothing was saved. Reload to review. (Switching off discards the verifications, attestations and evidence recorded on it.)"], conflicts: [{ key: "pricing", label: "supplier pricing" }] };
    }
    if (submission && base !== undefined && canEnterPricingInputs(viewer)) {
      const baseSub = base ?? emptySubmission(submission.ruleVersionId);
      if (base !== null && !prior) return { ok: false, errors: ["Supplier pricing was switched off by someone else since you loaded it. Nothing was saved. Reload to review; your typed values are kept until you choose."], conflicts: [{ key: "pricing", label: "supplier pricing (switched off)" }] };
      const m = mergePricing(baseSub, prior ? submissionFrom(prior) : emptySubmission(submission.ruleVersionId), submission, prior);
      if (m.conflicts.length > 0) return { ok: false, errors: [conflictMessage(m.conflicts)], conflicts: m.conflicts };
      submission = m.merged;
    }
    const res = submission ? applyPricingSubmission(prior, submission, viewer, email, nowIso, reason, q.draft.quoteType, autoFlags) : disablePricing(prior, viewer, reason);
    return res.ok ? { res, reason } : res;
  });
}

/**
 * Records an INDEPENDENT review of supplier costs as one immutable revision (who, when, what evidence, which exact cost). Prices, the pricing date and the customer total do not change.
 * The reviewer must hold a reviewer role, see costs, and not be the person who entered the cost; the whole request is refused otherwise.
 */
export function verifyEstimatorCosts(
  db: Db, orgId: string, quoteId: string, viewer: Viewer, email: string, items: VerifyItem[], evidence: string, nowIso: string = new Date().toISOString(),
): Promise<ApplyOutcome | ApplyFailure> {
  return persist(db, orgId, quoteId, email, (q) => {
    const prior = q.draft.estimator.pricing;
    if (!prior) return { ok: false, errors: ["Supplier pricing is not switched on for this quotation."] };
    const sel = selectRuleVersion(prior.ruleVersionId);
    if (!sel.ok) return { ok: false, errors: [sel.error] };
    const v = applyCostVerification(prior, items, viewer, email, nowIso, evidence, sel.rules);
    return v.ok ? { res: { ok: true, kind: "CHANGED", next: v.next, changes: v.changes }, reason: `Independent cost verification: ${evidence.trim()}` } : v;
  });
}

/**
 * Records an INDEPENDENT attestation of forward-cover rates as one immutable revision (who, when, what evidence, which exact rate). Prices, the pricing date and the customer total do not
 * change. The reviewer must hold a reviewer role, see costs, and not be the person who entered the rate; the whole request is refused otherwise.
 */
export function attestEstimatorRates(
  db: Db, orgId: string, quoteId: string, viewer: Viewer, email: string, items: AttestItem[], evidence: string, nowIso: string = new Date().toISOString(),
): Promise<ApplyOutcome | ApplyFailure> {
  return persist(db, orgId, quoteId, email, (q) => {
    const prior = q.draft.estimator.pricing;
    if (!prior) return { ok: false, errors: ["Supplier pricing is not switched on for this quotation."] };
    const sel = selectRuleVersion(prior.ruleVersionId);
    if (!sel.ok) return { ok: false, errors: [sel.error] };
    const v = applyRateAttestation(prior, items, viewer, email, nowIso, evidence, sel.rules);
    return v.ok ? { res: { ok: true, kind: "CHANGED", next: v.next, changes: v.changes }, reason: `Independent forward-cover rate attestation: ${evidence.trim()}` } : v;
  });
}

/**
 * Records pricing-evidence notes for SKU-less manual items as one immutable revision. The evidence is bound (by a hash the SERVER computes from the freshly evaluated, cost-visible budget,
 * never from anything the client sent) to the item's current price. No price changes.
 */
export function recordManualPriceEvidence(
  db: Db, orgId: string, quoteId: string, viewer: Viewer, email: string, items: EvidenceItem[], nowIso: string = new Date().toISOString(),
): Promise<ApplyOutcome | ApplyFailure> {
  return persist(db, orgId, quoteId, email, (q) => {
    const prior = q.draft.estimator.pricing;
    if (!prior) return { ok: false, errors: ["Supplier pricing is not switched on for this quotation."] };
    const ev = evaluateDraft(q.draft, evaluationContext(false));
    const v = applyManualEvidence(prior, ev.budget, items, viewer, email, nowIso);
    return v.ok ? { res: { ok: true, kind: "CHANGED", next: v.next, changes: v.changes }, reason: `Pricing evidence recorded for ${new Set(items.map((i) => i.itemKey)).size} manual item(s)` } : v;
  });
}
