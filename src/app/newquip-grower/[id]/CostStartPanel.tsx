"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import type { WorkspaceBundle } from "@/lib/newquip-quotes/pricing-service";
import type { BudgetQuote } from "@/newquip/grower/quote-bridge";
import { activationPreview, money } from "@/newquip/quote/estimator-workspace";
import { applyEditor, revisionReason, type SkuEditor } from "@/newquip/quote/workspace-submission";
import { applyEstimatorPricingAction, getEstimatorPricingAction } from "../pricing-actions";
import { SkuCostForm, type SaveResult } from "./WorkspaceEditors";

// COST & VERIFY, supplier pricing not yet on: the first thing the Estimator sees is the queue of items that need a supplier cost, ONE cost form for the selected item, and the pricing impact of the
// first save beside it. Nothing here prices anything: the figures come from activationPreview (the same model the page uses) and the save is the existing first-cost action (applyEstimatorPricingAction
// with no stored pricing as its base), which switches supplier pricing on as a recorded revision.

type EvidenceRow = { id: string; label: string; status: string };
const BY: Record<string, string> = { penning_rate: "Priced from the penning rate", estimator_input: "Priced by the Estimator", estimator_resolution: "Priced by the Estimator (manual price)", budget_rate: "Priced from the Budget rate" };

/** Lines the Estimator prices on purpose, so they never need a supplier cost: kept out of the queue and listed separately with their real status. */
export function estimatorPricedRows(budget: BudgetQuote): EvidenceRow[] {
  return budget.lines.filter((l) => l.status === "priced" && l.pricedBy !== null && l.pricedBy !== "price_source")
    .map((l) => ({ id: String(l.itemKey), label: l.label, status: `${BY[l.pricedBy as string] ?? "Priced by the Estimator"}${l.provisional ? " · provisional" : ""}` }));
}

export function CostStartPanel({ quoteId, budget, confirmedCents, canEdit, reload, onDirtyChange, onUseLegacy, pausedReason = null }: {
  quoteId: string; budget: BudgetQuote; confirmedCents: number | null; canEdit: boolean; reload: () => Promise<void> | void; onDirtyChange?: (dirty: boolean) => void; onUseLegacy?: () => void; pausedReason?: string | null;
}) {
  const pv = activationPreview(budget);
  const [bundle, setBundle] = useState<WorkspaceBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sku, setSku] = useState<string | null>(pv.starters[0]?.sku ?? null);
  const [formDirty, setFormDirty] = useState(false);
  const [pendingSku, setPendingSku] = useState<string | null>(null);
  const load = useCallback(() => { void getEstimatorPricingAction(quoteId).then((r) => { if (r.ok && r.data) { setBundle(r.data); setError(null); } else setError(r.error ?? "Supplier pricing could not be loaded."); }, () => setError("Supplier pricing could not be read.")); }, [quoteId]);
  useEffect(() => { if (canEdit && !bundle) load(); }, [canEdit, bundle, load]);
  const starter = pv.starters.find((s) => s.sku === sku) ?? pv.starters[0];
  const select = (next: string) => { if (next === starter?.sku) return; if (formDirty) { setPendingSku(next); return; } setSku(next); };
  const setDirty = (d: boolean) => { setFormDirty(d); onDirtyChange?.(d); };

  async function activate(k: string, ed: SkuEditor): Promise<SaveResult> {
    const sub = applyEditor(null, k, ed, new Date().toISOString());
    if (!sub) return { ok: false, errors: ["The values are not complete, so supplier pricing was not switched on."] };
    const r = await applyEstimatorPricingAction(quoteId, sub, revisionReason(`switch on supplier pricing (first cost: ${k})`), null);
    if (!r.ok) return { ok: false, errors: r.errors?.length ? r.errors : [r.error ?? "Could not switch supplier pricing on."] };
    await reload();
    return { ok: true };
  }

  const impact = (
    <section className="rounded-xl border border-slate-200 bg-white" data-testid="activation-preview" aria-labelledby="before-you-save">
      <h3 id="before-you-save" className="border-b border-slate-200 px-4 py-3 text-base font-bold text-slate-900">Before you save</h3>
      <dl className="flex flex-col gap-2 px-4 py-3 text-sm">
        <div className="flex items-baseline justify-between gap-3"><dt>Current quotation ex VAT</dt><dd className="font-semibold tabular-nums" data-testid="impact-current">{money(pv.currentTotal)}</dd></div>
        {pv.excluded.length > 0 && (
          <div className="border-t border-slate-200 pt-2">
            <dt className="text-slate-800">Excluded until costed</dt>
            <dd><ul className="mt-1 flex flex-col gap-0.5">{pv.excluded.map((e) => <li key={e.id} className="flex justify-between gap-3" data-testid={`activation-excluded-${e.id}`}><span>{e.label}</span><span className="tabular-nums">−{money(e.previous)}</span></li>)}</ul>
              <p className="mt-1 flex justify-between gap-3 font-semibold"><span>Total excluded</span><span className="tabular-nums" data-testid="activation-excluded-total">{money(pv.excludedTotal)}</span></p></dd>
          </div>
        )}
        <div className="flex items-baseline justify-between gap-3 border-t border-slate-200 pt-2"><dt>Estimated partial total before new costs <span className="font-normal text-slate-700">(not a quotation value)</span></dt><dd className="font-semibold tabular-nums" data-testid="activation-total-after">{money(pv.totalAfter)}</dd></div>
      </dl>
      <p className="mx-4 mb-3 rounded-lg border border-amber-600 bg-amber-50 px-3 py-2 text-sm text-amber-900">Saving the first cost turns on supplier pricing. Each item is priced again as its cost is entered.</p>
      <p className="px-4 pb-4 text-sm text-slate-800" data-testid="reconfirm-note">{confirmedCents !== null ? <>The Rep confirmed {money(confirmedCents / 100)}. If the total changes, the Rep must reconfirm it under the existing rules.</> : "If the total changes, the Rep must reconfirm it under the existing rules."}</p>
    </section>
  );

  const queueSection = (
      <section id="cost-queue" className="overflow-hidden rounded-xl border border-slate-200 bg-white" data-testid="cost-queue" aria-labelledby="cost-queue-h">
        <h3 id="cost-queue-h" className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-base font-bold text-slate-900">Supplier costs to enter <span className="font-normal text-slate-700">· {pv.excluded.length}</span></h3>
        {pv.excluded.length === 0 ? <p className="px-4 py-3 text-sm text-slate-800" data-testid="activation-none">Nothing needs a supplier cost. Every line is priced from the Estimator&apos;s own basis.</p> : (
          <>
          <div className="hidden grid-cols-[minmax(0,1fr)_9rem_7.5rem] gap-x-4 bg-slate-100 px-4 py-1 text-xs font-semibold text-slate-800 sm:grid" aria-hidden><span>Item</span><span>SKU</span><span>Action</span></div>
          <ul className="divide-y divide-slate-200">
            {pv.excluded.map((e) => {
              const st = pv.starters.find((s) => s.itemKey === e.id);
              const selected = !!st && st.sku === starter?.sku;
              return (
                <li key={e.id} data-testid={`queue-row-${e.id}`} aria-current={selected ? "true" : undefined} className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0 px-4 py-1 text-sm sm:grid-cols-[minmax(0,1fr)_9rem_7.5rem] ${selected ? "border-l-4 border-primary bg-sky-50" : "border-l-4 border-transparent"}`}>
                  <span className="min-w-0 font-semibold text-slate-900">{e.label}</span>
                  <span className="col-start-1 text-xs text-slate-700 tabular-nums sm:col-start-auto sm:text-sm" data-testid={`queue-sku-${e.id}`}>{st?.sku ?? "No single SKU"}</span>
                  {st ? <Button type="button" variant={selected ? "secondary" : "ghost"} className="min-h-11 max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1" disabled={!canEdit} aria-label={`Enter cost for ${e.label}`} onClick={() => select(st.sku)} data-testid={`enter-cost-${e.id}`}>{selected ? "Selected" : "Enter cost"}</Button>
                    : <span className="text-xs text-slate-700">{e.why}</span>}
                </li>
              );
            })}
          </ul>
          </>
        )}
        {pendingSku && (
          <div className="border-t border-slate-200 px-4 py-3" role="alert" data-testid="switch-warning">
            <p className="text-sm text-amber-900">You have typed values for {starter?.label}. Switching to another item discards them.</p>
            <div className="mt-2 flex flex-wrap gap-2"><Button type="button" className="min-h-11" onClick={() => { setSku(pendingSku); setPendingSku(null); setFormDirty(false); onDirtyChange?.(false); }}>Discard and switch</Button><Button type="button" variant="secondary" className="min-h-11" onClick={() => setPendingSku(null)}>Keep editing</Button></div>
          </div>
        )}
      </section>
  );

  return (
    <div className="space-y-3" data-testid="activation-panel">
      {!canEdit && <p className="text-sm text-slate-800" data-testid="activation-readonly">Only an Estimator can enter supplier costs.</p>}
      {canEdit && pv.starters.length === 0 && pv.excluded.length > 0 && (
        <Alert tone="warning"><span data-testid="activation-no-starter">No single-product line can take the first supplier cost here, so supplier costing cannot be started from this screen. {onUseLegacy ? "The older costing panel can still switch it on." : "Use the older costing panel below to switch supplier pricing on."}</span>{onUseLegacy && <span className="ml-2"><button type="button" className="min-h-11 font-semibold text-primary underline" onClick={onUseLegacy} data-testid="use-legacy">Open the older costing panel</button></span>}</Alert>
      )}
      {!(canEdit && starter) && queueSection}
      {canEdit && starter && (
        <section data-testid="cost-form-panel" aria-label={`Supplier cost for ${starter.label}`}>
          {pausedReason && <div className="mb-3"><Alert tone="warning"><span data-testid="activation-paused">{pausedReason}</span></Alert></div>}
          {error && <div className="mb-3 flex flex-wrap items-center gap-3"><Alert tone="warning"><span data-testid="activation-error">{error}</span></Alert><Button type="button" variant="secondary" className="min-h-11" onClick={load}>Try again</Button></div>}
          {bundle ? <SkuCostForm key={starter.sku} quoteId={quoteId} sku={starter.sku} label={starter.label} quantity={starter.quantity ?? 0} bundle={bundle} canEdit={canEdit && !pausedReason} save={activate} onDirty={setDirty} saveLabel="Save cost and switch on supplier pricing" testId="activation-form" impact={impact} lead={queueSection} /> : <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start"><div className="flex min-w-0 flex-col gap-3">{queueSection}{!error && <p className="text-sm text-slate-700" data-testid="activation-loading">Loading…</p>}</div>{impact}</div>}
        </section>
      )}
    </div>
  );
}

/** The lines the Estimator prices on purpose (no supplier cost needed), as a compact evidence list with each line's real status. Separate from the queue above. */
export function EstimatorPricedList({ budget }: { budget: BudgetQuote }) {
  const evidence = estimatorPricedRows(budget);
  return (
    <details open className="rounded-xl border border-slate-200 bg-white" data-testid="estimator-priced">
        <summary className="min-h-11 cursor-pointer bg-slate-50 px-4 py-3 text-base font-bold text-slate-900">Priced by the Estimator <span className="font-normal text-slate-700">· no supplier cost needed · {evidence.length}</span></summary>
        {evidence.length === 0 ? <p className="px-4 py-3 text-sm text-slate-700">No line is priced on the Estimator&apos;s own basis.</p> : (
          <ul className="divide-y divide-slate-200">{evidence.map((r) => <li key={r.id} className="flex flex-wrap justify-between gap-x-4 px-4 py-2 text-sm" data-testid={`priced-row-${r.id}`}><span className="font-semibold text-slate-900">{r.label}</span><span className="text-slate-700">{r.status}</span></li>)}</ul>
        )}
    </details>
  );
}
