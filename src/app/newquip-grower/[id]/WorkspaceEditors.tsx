"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { WorkspaceBundle } from "@/lib/newquip-quotes/pricing-service";
import { CHOICE_PRODUCT_NAMES, manualSelectionSkusFor, packageFor, type TemplateRevision } from "@/newquip/grower/commercial";
import type { GrowerItemKey } from "@/newquip/grower/types";
import { decodeManualReason, encodeManualReason, manualPriceComplete, money } from "@/newquip/quote/estimator-workspace";
import { applyEditor, editorFrom, editorProblems, fxContext, isForeign, markupInForceText, parseCostText, previewLine, type SkuEditor } from "@/newquip/quote/workspace-submission";
import { ProductMappingPicker } from "./ProductMappingPicker";
import { SupplierCostSection } from "./SupplierCostSection";

// The focused editors of the Estimator workspace. One editor per product. They keep what was typed in local state until a save succeeds (a refused or conflicting save never clears a field),
// report whether anything typed is unsaved so the workspace can warn before leaving, and show the model's own calculation of what the typed values would price at.

const areaCls = "w-full rounded-lg border-[1.5px] border-slate-500 bg-white px-3 py-2 text-[15px] text-slate-900";
const Section = ({ title, hint, children, testId }: { title: string; hint?: string; children: ReactNode; testId?: string }) => (
  <section className="rounded-xl border border-slate-200 bg-white p-5" data-testid={testId}><h3 className="mb-3 text-[15px] font-bold text-slate-900">{title}{hint && <span className="ml-2 font-normal text-slate-600">· {hint}</span>}</h3>{children}</section>
);
const Hint = ({ children }: { children: ReactNode }) => <p className="mt-1.5 text-[12.5px] text-slate-700">{children}</p>;
export type SaveResult = { ok: boolean; errors?: string[] };

export function Rail({ tasks, activeId, onSelect }: { tasks: Array<{ id: string; n: number; label: string }>; activeId: string; onSelect: (id: string) => void }) {
  return (
    <nav aria-label="Tasks" className="flex min-w-0 flex-col gap-1.5 sm:w-[210px] sm:shrink-0">
      <p className="mb-1 text-xs font-bold tracking-widest text-slate-600">TASKS</p>
      {tasks.map((t) => <button key={t.id} type="button" onClick={() => onSelect(t.id)} aria-current={t.id === activeId ? "true" : undefined} className={`min-h-11 rounded-lg px-3 text-left text-sm ${t.id === activeId ? "border-[1.5px] border-primary bg-slate-50 font-semibold" : "border border-transparent hover:bg-slate-100"}`}>{t.n} &nbsp;{t.label}</button>)}
    </nav>
  );
}

/** One product's supplier cost, currency, FX, freight and price. Used for a single SKU line, a package component, and the door once chosen. */
export function SkuCostForm({ quoteId, sku, label, quantity, bundle, canEdit, save, onDirty, onSaved, saveLabel = "Save cost", testId = "sku-form", impact, lead, currentTotal }: {
  quoteId: string; sku: string; label: string; quantity: number; bundle: WorkspaceBundle; canEdit: boolean;
  save: (sku: string, e: SkuEditor) => Promise<SaveResult>; onDirty: (dirty: boolean) => void; onSaved?: () => void; saveLabel?: string; testId?: string;
  /** Pricing impact shown beside the form on wide screens and directly above Save on narrow ones (the first supplier cost). */
  impact?: ReactNode;
  /** Shown at the top of the left column, so the queue and the selected form sit together beside the pricing impact. */
  lead?: ReactNode;
  /** The quotation total today (ex VAT), shown first in the pricing-impact card when there is no separate `impact`. */
  currentTotal?: string;
}) {
  const [initial, setInitial] = useState<SkuEditor>(() => editorFrom(bundle.current, sku));
  const [ed, setEd] = useState<SkuEditor>(initial);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const dirty = JSON.stringify(ed) !== JSON.stringify(initial);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const fx = fxContext(bundle.current, sku, ed.currency);
  const problems = editorProblems(ed, fx);
  const nowIso = useMemo(() => new Date().toISOString(), [ed]); // eslint-disable-line react-hooks/exhaustive-deps
  const sub = useMemo(() => (problems.length === 0 ? applyEditor(bundle.current, sku, ed, nowIso) : null), [bundle.current, sku, ed, nowIso]); // eslint-disable-line react-hooks/exhaustive-deps
  const pv = useMemo(() => previewLine(sub, sku, quantity, nowIso), [sub, sku, quantity, nowIso]);
  const row = bundle.view.rows.find((r) => r.sku === sku);
  const set = (f: (e: SkuEditor) => void) => { setSaved(null); setEd((p) => { const n = structuredClone(p); f(n); return n; }); };
  const foreign = isForeign(ed.currency);
  const disabled = !canEdit || busy;
  // Freight and the selling-price override are compact expandable sections. One that holds a blocker opens by itself, and "Go to the field" takes the user straight to it.
  const sectionOf = (t: string): "freight" | "price" | null => (/freight|add-on/i.test(t) ? "freight" : /selling price|override/i.test(t) ? "price" : null);
  const blockedSection = problems.map(sectionOf).find((x) => x !== null) ?? null;
  const [openSec, setOpenSec] = useState<{ freight: boolean; price: boolean }>({ freight: blockedSection === "freight", price: blockedSection === "price" });
  // A section that starts holding a blocker opens by itself (adjusting state while rendering, the documented pattern); the user can still close it.
  const [prevBlocked, setPrevBlocked] = useState(blockedSection);
  if (blockedSection !== prevBlocked) { setPrevBlocked(blockedSection); if (blockedSection) setOpenSec((o) => ({ ...o, [blockedSection]: true })); }
  const freightRef = useRef<HTMLDetailsElement>(null); const priceRef = useRef<HTMLDetailsElement>(null);
  const goToField = (sec: "freight" | "price") => { setOpenSec((o) => ({ ...o, [sec]: true })); setTimeout(() => { const el = (sec === "freight" ? freightRef : priceRef).current; if (el) el.open = true; el?.scrollIntoView({ block: "center" }); el?.querySelector<HTMLElement>("input")?.focus(); }, 50); };
  async function doSave() {
    if (problems.length > 0 || busy) return;
    setBusy(true); setErrors([]); setSaved(null);
    try {
      const r = await save(sku, ed);
      if (!r.ok) { setErrors(r.errors?.length ? r.errors : ["Could not save. Nothing you typed was lost."]); return; }
      setInitial(structuredClone(ed)); setSaved("Saved."); onDirty(false); onSaved?.();
    } catch { setErrors(["That did not complete (the connection or the server failed). Nothing you typed was lost."]); } finally { setBusy(false); }
  }
  const why = !canEdit ? "Only an Estimator can enter pricing." : problems.length > 0 ? `Needs: ${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ""}` : !dirty ? (saved ?? "No unsaved changes.") : "Ready to save.";
  const jump = blockedSection; // the first blocker that sits in a collapsed section, wherever it is in the list
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start" data-testid={testId}>
      <div className="flex min-w-0 flex-col gap-3">
        {lead}
        {lead ? (
          <div className="rounded-xl border border-slate-200 bg-white p-4" data-testid="supplier-cost-card"><h3 className="sr-only">Supplier cost · {label} · {sku}</h3>
            <SupplierCostSection quoteId={quoteId} sku={sku} ed={ed} set={set} disabled={disabled} />
          </div>
        ) : (
          <Section title="Supplier cost" hint={`${label} · ${sku}`}>
            <SupplierCostSection quoteId={quoteId} sku={sku} ed={ed} set={set} disabled={disabled} />
          </Section>
        )}
        {foreign && (
          <Section title="Exchange rate" hint={`${ed.currency} to rand`}>
            <p className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-900" data-testid="fx-shared-note">This rate applies to every {ed.currency} product on this quotation{fx.others.length > 0 ? <>: also {fx.others.join(", ")}. {fx.hasForward ? "A forward-cover contract is in force for them." : ""}</> : <>. No other product uses {ed.currency} yet.</>}</p>
            <div role="radiogroup" aria-label="Exchange rate" className="flex flex-wrap gap-3">
              <label className={`flex min-w-[15rem] flex-1 cursor-pointer gap-2 rounded-lg border-[1.5px] p-3 text-sm ${ed.fxMode === "spot" ? "border-primary bg-slate-50" : "border-slate-400"}`}><input type="radio" name={`fx-${sku}`} className="mt-0.5 size-5" checked={ed.fxMode === "spot"} disabled={disabled} onChange={() => set((d) => { d.fxMode = "spot"; })} /><span><strong>Spot rate</strong><br /><span className="text-xs text-slate-700">A spot rate older than the rule&rsquo;s limit expires and blocks pricing.</span></span></label>
              <label className={`flex min-w-[15rem] flex-1 cursor-pointer gap-2 rounded-lg border-[1.5px] p-3 text-sm ${ed.fxMode === "forward" ? "border-primary bg-slate-50" : "border-slate-400"}`}><input type="radio" name={`fx-${sku}`} className="mt-0.5 size-5" checked={ed.fxMode === "forward"} disabled={disabled} onChange={() => set((d) => { d.fxMode = "forward"; })} /><span><strong>My forward-cover contract</strong><br /><span className="text-xs text-slate-700">Needs a contract reference, validity dates and a reason. A Manager attests it.</span></span></label>
            </div>
            {ed.fxMode === "spot" ? (
              <div className="mt-4 flex flex-wrap gap-4"><div className="w-44"><Input label={`${ed.currency} spot rate`} inputMode="decimal" className="tabular-nums" value={ed.spotRateText} disabled={disabled} onChange={(e) => set((d) => { d.spotRateText = e.target.value; })} /></div><div className="min-w-[14rem] flex-1"><Input label="Rate source" value={ed.spotSource} disabled={disabled} onChange={(e) => set((d) => { d.spotSource = e.target.value; })} /></div></div>
            ) : (
              <div className="mt-4 flex flex-wrap gap-4">
                <div className="w-40"><Input label="Forward-cover rate" inputMode="decimal" className="tabular-nums" value={ed.forward.rateText} disabled={disabled} onChange={(e) => set((d) => { d.forward.rateText = e.target.value; })} /></div>
                <div className="w-28"><Input label="Cover days" inputMode="numeric" value={ed.forward.coverDaysText} disabled={disabled} onChange={(e) => set((d) => { d.forward.coverDaysText = e.target.value; })} /></div>
                <div className="min-w-[12rem] flex-1"><Input label="Contract reference" value={ed.forward.reference} disabled={disabled} onChange={(e) => set((d) => { d.forward.reference = e.target.value; })} /></div>
                <div className="w-40"><Input label="Valid from" placeholder="YYYY-MM-DD" value={ed.forward.validFrom} disabled={disabled} onChange={(e) => set((d) => { d.forward.validFrom = e.target.value; })} /></div>
                <div className="w-40"><Input label="Valid until" placeholder="YYYY-MM-DD" value={ed.forward.validUntil} disabled={disabled} onChange={(e) => set((d) => { d.forward.validUntil = e.target.value; })} /></div>
                <div className="min-w-[14rem] flex-[1_1_100%]"><Input label="Why this rate applies" value={ed.forward.reason} disabled={disabled} onChange={(e) => set((d) => { d.forward.reason = e.target.value; })} /></div>
              </div>
            )}
          </Section>
        )}
        <details ref={freightRef} open={openSec.freight} onToggle={(e) => { const isOpen = (e.currentTarget as HTMLDetailsElement).open; setOpenSec((o) => ({ ...o, freight: isOpen })); }} className="rounded-xl border border-slate-200 bg-white" data-testid="freight-section">
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900">Freight and landed cost{blockedSection === "freight" && <span className="ml-2 font-normal text-amber-900" data-testid="freight-blocker">Needs attention</span>}</summary>
          <div className="px-4 pb-4">
          <div className="flex flex-wrap gap-4">
            <div className="w-44"><Input label="Freight factor" inputMode="decimal" className="tabular-nums" value={ed.freightFactorText} disabled={disabled} onChange={(e) => set((d) => { d.freightFactorText = e.target.value; })} helperText="1 means none. 1.2 adds 20%." /></div>
            <div className="w-52"><Input label="Fixed add-on per unit (R)" inputMode="decimal" className="tabular-nums" value={ed.addOnText} disabled={disabled} onChange={(e) => set((d) => { d.addOnText = e.target.value; })} helperText="Duty, clearing, local freight." /></div>
            <div className="min-w-[12rem] flex-1"><Input label="Freight source" value={ed.freightSource} disabled={disabled} onChange={(e) => set((d) => { d.freightSource = e.target.value; })} /></div>
          </div>
          </div>
        </details>
        <details ref={priceRef} open={openSec.price || ed.override.on} onToggle={(e) => { const isOpen = (e.currentTarget as HTMLDetailsElement).open; setOpenSec((o) => ({ ...o, price: isOpen })); }} className="rounded-xl border border-slate-200 bg-white" data-testid="price-section">
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900">Selling price override{blockedSection === "price" && <span className="ml-2 font-normal text-amber-900" data-testid="price-blocker">Needs attention</span>}</summary>
          <div className="px-4 pb-4">
          <p className="text-sm text-slate-800">Calculated from landed cost and the project rule. {pv?.priceCents != null && <strong className="tabular-nums" data-testid="calc-price-inline">{money(pv.priceCents / 100)} each, ex VAT.</strong>}</p>
          <p className="mt-1.5 text-[12.5px] text-slate-700" data-testid="markup-source">{markupInForceText(bundle.current)}</p>
          <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={ed.override.on} disabled={disabled} onChange={(e) => set((d) => { d.override.on = e.target.checked; })} /><span><strong>Quote a different selling price for this product</strong> <span className="text-slate-700">(an exception: needs a reason, shown as an override, audited)</span></span></label>
          {ed.override.on && (
            <div className="mt-2 flex flex-wrap gap-4"><div className="w-44"><Input label="Selling price each (R)" inputMode="decimal" className="tabular-nums" value={ed.override.priceText} disabled={disabled} onChange={(e) => set((d) => { d.override.priceText = e.target.value; })} /></div><div className="min-w-[14rem] flex-1"><Input label="Reason for the override" value={ed.override.reason} disabled={disabled} onChange={(e) => set((d) => { d.override.reason = e.target.value; })} /></div></div>
          )}
          <Hint>Cost overrides of the old Cin7 cost capture do not apply once supplier pricing is on: the supplier cost above is the cost. This selling-price override is the existing authorised exception.</Hint>
          </div>
        </details>
        <div className="rounded-lg bg-slate-50 px-4 py-3 text-[13px] text-slate-900">A Manager verifies this cost independently. You cannot verify your own entry. The Rep never sees cost, rate or margin.</div>
      </div>
      <aside aria-label="Pricing impact" className="flex min-w-0 flex-col gap-3 lg:row-span-2 lg:col-start-2 lg:row-start-1" data-testid="impact-aside">
        {impact}
      <div role="group" aria-labelledby={`${testId}-calc`} className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-200 bg-white p-5 text-sm" data-testid="live-calc">
        <h3 id={`${testId}-calc`} className="text-base font-bold">{!impact && lead ? "Before you save" : "This line, as you type"}</h3>
        {!impact && lead && currentTotal && <div className="flex justify-between"><span>Current quotation ex VAT</span><span className="font-semibold tabular-nums" data-testid="impact-current">{currentTotal}</span></div>}
        {!pv ? <p className="text-slate-700">Complete the fields to see the price.</p> : (
          <>
            <div className="flex justify-between"><span>Landed cost each</span><span className="tabular-nums">{pv.landedCents == null ? "—" : money(pv.landedCents / 100)}</span></div>
            <div className="flex justify-between font-bold"><span>Selling price each</span><span className="tabular-nums">{pv.priceCents == null ? "not priced" : money(pv.priceCents / 100)}</span></div>
            <div className="flex justify-between border-t border-slate-200 pt-2"><span>× {quantity.toLocaleString("en-ZA").replace(/\s/g, ",")}</span><strong className="tabular-nums">{pv.lineRevenueCents == null ? "—" : money(pv.lineRevenueCents / 100)}</strong></div>
            <div className="flex justify-between text-slate-700"><span>Indicative margin</span><span className="tabular-nums">{pv.margin?.marginPct == null ? "—" : `${pv.margin.marginPct.toFixed(1)}%`}</span></div>
            <p className="text-xs font-semibold text-amber-900">UNVERIFIED until a Manager verifies the cost.</p>
            {pv.issues.length > 0 && <ul className="list-disc pl-5 text-xs text-amber-900">{pv.issues.map((i) => <li key={i}>{i}</li>)}</ul>}
          </>
        )}
        {row && <p className="border-t border-slate-200 pt-2 text-xs text-slate-700" data-testid="stored-state">Saved state: {row.costStateText}.</p>}
      </div>
      </aside>
      <div className="flex min-w-0 flex-col gap-3 lg:col-start-1 lg:row-start-2">
        {errors.length > 0 && <Alert tone="warning"><ul className="list-disc pl-5" data-testid="save-errors">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" className="min-h-11" loading={busy} disabled={!canEdit || problems.length > 0 || busy || !dirty} onClick={doSave} aria-describedby={`${testId}-why`}>{saveLabel}</Button>
          <span id={`${testId}-why`} className="text-sm text-amber-900" data-testid="save-why" role="status">{why}</span>
          {jump && !busy && <button type="button" className="min-h-11 text-sm font-semibold text-primary underline" onClick={() => goToField(jump)} data-testid="go-to-blocker">{jump === "freight" ? "Go to the freight field" : "Go to the selling price field"}</button>}
        </div>
      </div>
    </div>
  );
}
function parseProblem(text: string): string | undefined { const c = parseCostText(text); return c.kind === "bad" ? c.message : undefined; }

/** Manual quotation price with its REASON and EVIDENCE (both mandatory), stored in the existing reason field in the labelled format. Provisional wherever it appears. */
export function ManualPriceForm({ itemKey, label, quantity, existing, canEdit, parts, save, onDirty, onSaved, remove }: {
  itemKey: string; label: string; quantity: number; existing: { unitPriceExVat: number; reason: string } | undefined; canEdit: boolean; parts?: ReactNode;
  save: (itemKey: string, unitPrice: number, storedReason: string) => Promise<SaveResult>; onDirty: (d: boolean) => void; onSaved?: () => void; remove?: (itemKey: string) => Promise<SaveResult>;
}) {
  const dec = decodeManualReason(existing?.reason);
  const [initial, setInitial] = useState(() => ({ price: existing ? String(existing.unitPriceExVat) : "", reason: dec.reason, evidence: dec.evidence }));
  const [price, setPrice] = useState(initial.price);
  const [reason, setReason] = useState(initial.reason);
  const [evidence, setEvidence] = useState(initial.evidence);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const n = Number(price.replace(/\s/g, "").replace(",", "."));
  const unit = price.trim() !== "" && Number.isFinite(n) ? n : null;
  const dirty = price !== initial.price || reason !== initial.reason || evidence !== initial.evidence;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const complete = manualPriceComplete(reason, evidence, unit);
  const missing = unit === null || unit <= 0 ? "Enter a price above zero." : reason.trim().length < 3 ? "Enter the reason." : evidence.trim().length < 10 ? "Enter the pricing evidence (at least 10 characters: quote reference, date, who gave it)." : evidence.trim().length > 500 ? "The pricing evidence is too long (at most 500 characters)." : null;
  async function doSave() {
    if (!complete || busy || unit === null) return;
    setBusy(true); setErrors([]); setSaved(null);
    try {
      const r = await save(itemKey, Math.round(unit * 100) / 100, encodeManualReason(reason, evidence));
      if (!r.ok) { setErrors(r.errors?.length ? r.errors : ["Could not save. Nothing you typed was lost."]); return; }
      setInitial({ price, reason, evidence }); setSaved("Saved."); onDirty(false); onSaved?.();
    } catch { setErrors(["That did not complete (the connection or the server failed). Nothing you typed was lost."]); } finally { setBusy(false); }
  }
  return (
    <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-start" data-testid="manual-form">
      <div className="flex min-w-0 flex-[1_1_28rem] flex-col gap-4">
        <div className="flex gap-3 rounded-xl border-2 border-amber-600 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="provisional-banner"><span className="mt-0.5 h-fit shrink-0 rounded bg-amber-800 px-2 py-0.5 text-xs font-bold text-white">PROVISIONAL</span><span><strong>Manual quotation price.</strong> This line is not priced from a supplier cost or the approved price source. It is labelled manual and provisional wherever it appears, including Manager approval, until NewQuip settles the product.</span></div>
        {parts}
        <Section title="Your quotation price" hint={`${label} · per unit, ex VAT`}>
          <div className="w-56"><Input label="Price each (R)" inputMode="decimal" className="tabular-nums" value={price} disabled={!canEdit || busy} onChange={(e) => { setSaved(null); setPrice(e.target.value); }} helperText="Required. Must be more than zero." /></div>
          <div className="mt-4"><label htmlFor="mp-reason" className="mb-1.5 block text-[13px] font-semibold">Reason</label><textarea id="mp-reason" rows={2} className={areaCls} value={reason} disabled={!canEdit || busy} onChange={(e) => { setSaved(null); setReason(e.target.value); }} /><Hint>Required. Why the normal price source cannot price this line.</Hint></div>
          <div className="mt-4"><label htmlFor="mp-evidence" className="mb-1.5 block text-[13px] font-semibold">Pricing evidence</label><textarea id="mp-evidence" rows={2} className={areaCls} value={evidence} disabled={!canEdit || busy} onChange={(e) => { setSaved(null); setEvidence(e.target.value); }} /><Hint>Required. Quote reference, date, validity and who gave it. Shown to the Manager with your reason, and kept with the price (it also satisfies the approval&apos;s pricing-evidence record). At least 10 characters.</Hint></div>
          {complete && unit !== null && <p className="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm tabular-nums">{quantity.toLocaleString("en-ZA").replace(/\s/g, ",")} × {money(unit)} = <strong>{money(unit * quantity)}</strong> ex VAT <span className="text-slate-700">· no cost, so no margin is calculated for this line</span></p>}
        </Section>
        <div className="rounded-lg bg-slate-50 px-4 py-3 text-[13px] text-slate-900">There is no supplier cost to verify on a manual price. The Manager reads your reason and evidence at approval and sees the line marked manual and provisional. The Rep sees only the price.</div>
        {errors.length > 0 && <Alert tone="warning"><ul className="list-disc pl-5" data-testid="save-errors">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" className="min-h-11" loading={busy} disabled={!canEdit || !complete || busy || !dirty} onClick={doSave} aria-describedby="mp-why">Save manual price</Button>
          {existing && remove && canEdit && <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={async () => { setBusy(true); try { const r = await remove(itemKey); if (!r.ok) setErrors(r.errors ?? ["Could not remove."]); else onSaved?.(); } finally { setBusy(false); } }}>Remove the manual price</Button>}
          <span id="mp-why" role="status" className="text-sm text-amber-900" data-testid="save-why">{!canEdit ? "Only an Estimator can enter a manual price." : missing ?? (!dirty ? (saved ?? "No unsaved changes.") : "Ready to save.")}</span>
        </div>
      </div>
      <aside className="flex min-w-0 flex-[1_1_16rem] flex-col gap-2 rounded-xl border border-slate-200 bg-white p-5 text-sm lg:max-w-xs" aria-label="This line">
        <h3 className="text-base font-bold">This line</h3>
        <span className="w-fit rounded bg-amber-800 px-2 py-0.5 text-xs font-bold text-white">PROVISIONAL · MANUAL PRICE</span>
        <div className="flex justify-between"><span>Price each</span><span className="tabular-nums">{unit && unit > 0 ? money(unit) : "—"}</span></div>
        <div className="flex justify-between text-slate-700"><span>Supplier cost</span><span>not applicable</span></div>
        <div className="flex justify-between text-slate-700"><span>Margin</span><span>none for this line</span></div>
        {dec.legacy && existing && <p className="text-xs text-amber-900" data-testid="legacy-reason">Earlier entry: its text is shown as the reason. Add the evidence.</p>}
      </aside>
    </div>
  );
}

/** PVC door (and any other product with no recommended SKU): choose the product, save it alone or with its price. */
export function ProductChoice({ templateRevision, itemKey, label, chosen, canEdit, busy, onChoose, children }: { templateRevision: TemplateRevision; itemKey: string; label: string; chosen: string | undefined; canEdit: boolean; busy: boolean; onChoose: (sku: string | null) => void; children?: ReactNode }) {
  const candidates = manualSelectionSkusFor(itemKey as GrowerItemKey, templateRevision);
  return (
    <Section title={`Step 1. Choose the ${label.toLowerCase()} product`} hint={candidates.length ? "there is no sizing rule, so this is your call" : "search the Cin7 catalogue"} testId="product-choice">
      {candidates.length > 0 ? (
        <div role="radiogroup" aria-label={`${label} product`} className="flex flex-col gap-2">
          {candidates.map((s) => <label key={s} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border-[1.5px] px-3.5 py-2.5 text-sm ${chosen === s ? "border-primary bg-slate-50" : "border-slate-400"}`}><input type="radio" name={`product-${itemKey}`} className="size-5" checked={chosen === s} disabled={!canEdit || busy} onChange={() => onChoose(s)} /><span><strong>{s}</strong>{PRODUCT_NAMES[s] ? ` · ${PRODUCT_NAMES[s]}` : ""}</span></label>)}
        </div>
      ) : <ProductMappingPicker label={label} value={chosen} disabled={!canEdit || busy} onChange={onChoose} />}
      <Hint>The product is checked as active in the synced Cin7 catalogue when it is saved and again at sign-off.</Hint>
      {children}
    </Section>
  );
}
const PRODUCT_NAMES = CHOICE_PRODUCT_NAMES;

/** Confirm a package (fixed definition where one exists, e.g. the seven-component cup drinker), then cost each component. A layout-driven package (pad cooling) has no fixed definition, so `packageFor` cannot list it: the components of the SAVED budget line are what is being confirmed, and are shown instead. */
export type ConfirmComponent = { description: string; qtyPerUnit?: number | null };
export function PackageConfirm({ templateRevision, itemKey, confirmed, canEdit, busy, onConfirm, lineComponents }: { templateRevision: TemplateRevision; itemKey: string; confirmed: boolean; canEdit: boolean; busy: boolean; onConfirm: (yes: boolean) => void; lineComponents?: ReadonlyArray<ConfirmComponent> }) {
  const fixedPkg = packageFor(itemKey as GrowerItemKey, templateRevision);
  const pkg = fixedPkg ?? (lineComponents && lineComponents.length > 0 ? { components: lineComponents, estimatorConfirmation: undefined, alternativeIdentity: undefined } : undefined);
  return (
    <Section title={`A. Confirm the ${pkg?.components.length ?? 7}-component package`} hint="the existing, supported pricing path" testId="package-confirm">
      {(pkg?.estimatorConfirmation || pkg?.alternativeIdentity) && <p className="mb-2 text-xs text-amber-900" data-testid="package-confirm-reason">{pkg.estimatorConfirmation ?? `The NewQuip Master lists ${pkg?.alternativeIdentity?.sku} (${pkg?.alternativeIdentity?.description}) as a different representation of this item. ${pkg?.alternativeIdentity?.note}`}</p>}
      <label className={`flex cursor-pointer items-start gap-3 rounded-lg border-[1.5px] p-3 text-sm ${confirmed ? "border-primary bg-slate-50" : "border-slate-400"}`}>
        <input type="checkbox" className="mt-0.5 size-5" checked={confirmed} disabled={!canEdit || busy} onChange={(e) => onConfirm(e.target.checked)} />
        <span>I confirm this package is priced from its {pkg?.components.length ?? 7} components below ({pkg?.components.map((c) => `${c.qtyPerUnit ?? ""} ${c.description}`.trim()).join("; ")}). Each is a Cin7 product. <span className="text-slate-700">Recorded with your name and the time when saved.</span></span>
      </label>
    </Section>
  );
}

/**
 * A DOCUMENTED BUDGET BASIS (door BOM cost + markup once; fixed control-panel price): the Estimator confirms the configuration, quantity and basis. There is NO supplier to choose and no cost form: these lines have no
 * supplier-cost record by design (see BudgetBasisKind). The confirmation is saved with the draft; the pricing-evidence note that verifies the basis is recorded from the line's evidence row.
 */
export function BudgetBasisConfirm({ label, quantity, unitPrice, basisKind, plain, detail, configuration, confirmed, canEdit, busy, onConfirm, onChooseProduct }: {
  label: string; quantity: number; unitPrice: number | null; basisKind: "fixed_selling_price" | "bom_cost_markup" | null; plain: string; detail: string; configuration?: string | null;
  confirmed: boolean; canEdit: boolean; busy: boolean; onConfirm: (yes: boolean) => void; onChooseProduct?: () => void;
}) {
  const fixed = basisKind === "fixed_selling_price";
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="budget-basis-editor">
      <Section title={`A. Confirm the ${fixed ? "fixed Budget selling price" : "documented Budget cost basis"}`} hint={fixed ? "no supplier, no freight, no markup" : "no supplier, markup once, no freight"} testId="budget-basis-confirm">
        <p className="mb-2 text-xs text-amber-900" data-testid="budget-basis-plain">{plain}</p>
        <dl className="mb-3 grid gap-1 text-sm sm:grid-cols-[10rem_1fr]">
          {configuration && <><dt className="text-slate-700">Configuration</dt><dd data-testid="budget-basis-config">{configuration}</dd></>}
          <dt className="text-slate-700">Quantity</dt><dd className="tabular-nums">{quantity.toLocaleString("en-ZA").replace(/\s/g, ",")}</dd>
          <dt className="text-slate-700">Basis</dt><dd data-testid="budget-basis-detail">{detail}</dd>
          {unitPrice != null && <><dt className="text-slate-700">Selling price</dt><dd className="tabular-nums" data-testid="budget-basis-price">{money(unitPrice)} each, {money(unitPrice * quantity)} ex VAT</dd></>}
        </dl>
        <label className={`flex cursor-pointer items-start gap-3 rounded-lg border-[1.5px] p-3 text-sm ${confirmed ? "border-primary bg-slate-50" : "border-slate-400"}`}>
          <input type="checkbox" className="mt-0.5 size-5" checked={confirmed} disabled={!canEdit || busy} onChange={(e) => onConfirm(e.target.checked)} />
          <span>I confirm the configuration, quantity and {fixed ? "fixed Budget selling price" : "Budget cost basis"} for {label}. It stays provisional and is not an approved NewQuip price. <span className="text-slate-700">Recorded with your name and the time when saved.</span></span>
        </label>
      </Section>
      <div className="rounded-lg bg-slate-50 px-4 py-3 text-[13px] text-slate-900" data-testid="budget-basis-note">No supplier cost is needed or asked for here. After you confirm, record the pricing evidence that verifies this basis (the line then shows under &ldquo;Needs you&rdquo;). The Manager approves it as a Budget-priced line, not as a missing supplier cost.</div>
      {onChooseProduct && <p className="text-sm text-slate-800">Prefer to price it from a Cin7 supplier product? <button type="button" className="font-semibold text-primary underline" onClick={onChooseProduct}>Choose a Cin7 product instead</button>.</p>}
    </div>
  );
}

/** The M75 system price: the Estimator's commercial price per system, ex VAT. It is NOT a product mapping and has no supplier cost, so there is no cost, FX or verification here. Saved through the draft save. */
export function M75PriceForm({ itemKey, label, quantity, existing, canEdit, save, onDirty, onSaved }: {
  itemKey: string; label: string; quantity: number; existing: number | null | undefined; canEdit: boolean;
  save: (itemKey: string, unitPrice: number) => Promise<SaveResult>; onDirty: (d: boolean) => void; onSaved?: () => void;
}) {
  const [initial, setInitial] = useState(existing != null ? String(existing) : "");
  const [price, setPrice] = useState(initial);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const n = Number(price.replace(/\s/g, "").replace(",", "."));
  const unit = price.trim() !== "" && Number.isFinite(n) ? n : null;
  const dirty = price !== initial;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const ok = unit !== null && unit > 0;
  async function doSave() {
    if (!ok || busy || unit === null) return;
    setBusy(true); setErrors([]); setSaved(null);
    try {
      const r = await save(itemKey, Math.round(unit * 100) / 100);
      if (!r.ok) { setErrors(r.errors?.length ? r.errors : ["Could not save. Nothing you typed was lost."]); return; }
      setInitial(price); setSaved("Saved."); onDirty(false); onSaved?.();
    } catch { setErrors(["That did not complete (the connection or the server failed). Nothing you typed was lost."]); } finally { setBusy(false); }
  }
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="m75-form">
      <Section title="M75 system price" hint={`${label} · per system, ex VAT`}>
        <p className="mb-3 text-sm text-slate-800">Your price, by design: no supplier cost or verification.</p>
        <div className="w-56"><Input label="Price per system (R)" inputMode="decimal" className="tabular-nums" value={price} disabled={!canEdit || busy} onChange={(e) => { setSaved(null); setPrice(e.target.value); }} helperText="Required. Must be more than zero." /></div>
        {ok && unit !== null && <p className="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm tabular-nums">{quantity.toLocaleString("en-ZA").replace(/\s/g, ",")} × {money(unit)} = <strong>{money(unit * quantity)}</strong> ex VAT</p>}
      </Section>
      {errors.length > 0 && <Alert tone="warning"><ul className="list-disc pl-5" data-testid="save-errors">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" className="min-h-11" loading={busy} disabled={!canEdit || !ok || busy || !dirty} onClick={doSave} aria-describedby="m75-why">Save M75 price</Button>
        <span id="m75-why" role="status" className="text-sm text-amber-900" data-testid="save-why">{!canEdit ? "Only an Estimator can enter the M75 price." : !ok ? "Enter a price above zero." : !dirty ? (saved ?? "No unsaved changes.") : "Ready to save."}</span>
      </div>
    </div>
  );
}
