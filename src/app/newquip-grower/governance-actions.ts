"use server";

// NewQuip: commercial readiness (view for Estimator and Manager; approval by a Manager) and quotation validity extension (Manager). Re-authorised and organisation-scoped inside
// EVERY action. Nothing here reaches Cin7, changes a price or alters an issued document. Only async functions and erased types are exported.
import { authoriseActor, auditActor, errText, ownerEmailOf, type Actor, assertQuoteAccessFor } from "./actor";
import { createServiceRoleClient } from "@/supabase/server";
import { approveReadiness, extendValidity, readinessFor } from "@/lib/newquip-quotes/governance";
import type { ReadinessKey, ReadinessStatus } from "@/lib/newquip-quotes/commercial-readiness";

export interface ReadinessPanelRow { key: ReadinessKey; label: string; status: ReadinessStatus; values: string[]; approvedBy: string | null; approvedAt: string | null }
export interface ReadinessPanelView { rows: ReadinessPanelRow[]; demonstration: boolean; canApprove: boolean }
export interface GovernanceResult<T> { ok: boolean; error?: string; data?: T }

/** A Manager acting as themselves: a demonstration identity records no commercial act. */
const mayApprove = (a: Actor) => a.roles.has("manager") && !a.demo;

async function viewOf(a: Actor, quoteId: string): Promise<ReadinessPanelView> {
  const v = await readinessFor(createServiceRoleClient(), a.orgId, quoteId, process.env);
  return {
    demonstration: v.demonstration, canApprove: mayApprove(a),
    rows: v.items.map((i) => {
      const record = i.status === "approved" ? [...v.approvals].reverse().find((x) => x.item === i.key && x.values.some((value) => i.values.includes(value))) : undefined;
      return { key: i.key, label: i.label, status: i.status, values: i.values, approvedBy: record?.by ?? null, approvedAt: record?.at ?? null };
    }),
  };
}

export async function getCommercialReadinessAction(quoteId: string): Promise<GovernanceResult<ReadinessPanelView>> {
  try {
    const a = await authoriseActor(); await assertQuoteAccessFor(a, quoteId);
    if (!a.roles.has("estimator") && !a.roles.has("manager")) throw new Error("Only an Estimator or Manager can see commercial readiness.");
    return { ok: true, data: await viewOf(a, quoteId) };
  } catch (e) { return { ok: false, error: errText(e) }; }
}

/** Manager: approve exactly the values shown. A demonstration identity cannot record a commercial approval. */
export async function approveCommercialReadinessAction(quoteId: string, shown: Array<{ key: ReadinessKey; values: string[] }>): Promise<GovernanceResult<ReadinessPanelView>> {
  try {
    const a = await authoriseActor(); await assertQuoteAccessFor(a, quoteId);
    if (!mayApprove(a)) throw new Error("Only a Manager, signed in as themselves, can approve commercial values.");
    const db = createServiceRoleClient();
    const records = await approveReadiness(db, a.orgId, quoteId, { email: a.email, ownerEmail: ownerEmailOf(a) }, shown, process.env);
    await auditActor(db, a, { action: "newquip.commercial_values_approved", summary: `Approved commercial values for customer documents: ${records.map((r) => r.item).join(", ")}`, detail: { quoteId, approved: records.map((r) => ({ item: r.item, values: r.values })) } });
    return { ok: true, data: await viewOf(a, quoteId) };
  } catch (e) { return { ok: false, error: errText(e) }; }
}

/** Manager: extend the validity of the current issued document. The document itself is unchanged. */
export async function extendQuoteValidityAction(quoteId: string, input: { until: string; reason: string }): Promise<GovernanceResult<{ until: string }>> {
  try {
    const a = await authoriseActor(); await assertQuoteAccessFor(a, quoteId);
    if (!mayApprove(a)) throw new Error("Only a Manager, signed in as themselves, can extend a quotation's validity.");
    const db = createServiceRoleClient();
    const r = await extendValidity(db, a.orgId, quoteId, { email: a.email, ownerEmail: ownerEmailOf(a) }, input);
    await auditActor(db, a, { action: "newquip.quote_validity_extended", summary: `Extended quotation validity from ${r.previousUntil} to ${r.until}`, detail: { quoteId, documentId: r.documentId, previousUntil: r.previousUntil, until: r.until, reason: r.reason } });
    return { ok: true, data: { until: r.until } };
  } catch (e) { return { ok: false, error: errText(e) }; }
}
