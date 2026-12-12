"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { PendingNotice } from "@/components/ui/action-feedback";
import { OP } from "@/components/ui/operation-labels";
import { Status } from "@/components/ui/Status";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { formatSast } from "@/lib/approvals/time";
import { friendlyCin7Error } from "../cin7-error-text";
import {
  acceptIncompleteCostsAction, clearManualCostEstimateAction, captureLatestCostsAction, confirmUnitBasisAction, getQuoteCostEstimateAction, recalculateCostsAction, recordFxRateAction,
  selectSupplierAction, setManualCostEstimateAction, type QuoteCostView,
} from "../cost-actions";
import { fmtCents } from "../fields";
import { DisabledReason } from "@/components/ApprovalDisabledReason";
import { formatMicroAmount } from "@/lib/format-money";
import type { QuoteDraft } from "@/newquip/grower/draft";
import { latestOnly } from "@/newquip/grower/preview-draft";
import type { SupplierOption } from "@/lib/projects/supplier-price";
import { deriveUnitStatus, type UnitException } from "./cost-unit-status";

// INTERNAL physical-SKU cost estimate from Cin7 LATEST SUPPLIER PRICES, across every supplier, in ZAR. The page mounts it only for a viewer who may see costs
// (owner/admin, or an explicit Estimator / Manager); the server re-checks every action. A missing cost is MISSING and flags the margin incomplete; a manual estimate
// needs a reason and is labelled MANUAL. Once the quotation is approved the estimate (with the supplier, original price, currency and rate) is frozen.
//
// The panel NEVER disappears: while loading it says so, and if the server refuses or fails it shows the reason with a retry.

export interface CostPanelBodyProps {
  v: QuoteCostView | null; loading: boolean; error: string | null; note: string | null; busy: boolean; busyLabel?: string | null;
  /** The quotation has unsaved edits: this panel reflects the SAVED draft only. */
  unsaved?: boolean;
  manual: { sku: string; rand: string; reason: string } | null;
  onCapture: (replaceSelections?: boolean) => void; onRetry: () => void; onClearManual: (sku: string) => void;
  onStartManual: (sku: string) => void; onManualChange: (m: { sku: string; rand: string; reason: string } | null) => void; onSaveManual: () => void;
  onSelect?: (sku: string, supplier: { supplierId: string | null; supplierName: string | null }, reason: string) => void;
  onRecalculate?: () => void; onRecordFx?: (currency: string, rate: string, source: string, asOfIso: string) => void;
  onConfirmUnit?: (reason: string) => void; onAcceptIncomplete?: (reason: string) => void;
  /** The viewer's roles. When given, the legacy cost mutations (capture, supplier choice, recalculation, exchange rates, manual estimates, unit basis) are offered only to an Estimator and the incomplete-costing waiver only to a Manager, matching what the server accepts; others see a read-only note. Omitted: every control the server allows this viewer (previous behaviour). */
  roles?: { estimator: boolean; manager: boolean };
}

/** A datetime-local keeps focus on its inner segments, so the host never matches :focus-visible and showed only the browser's segment highlight: the ring follows :focus-within instead (same ring as the app-wide rule). */
export const DATETIME_FOCUS = "focus-within:[outline:2px_solid_var(--focus-ring)] focus-within:[outline-offset:2px]";
const price = (micro: number | null, cur: string | null) => (micro === null ? "-" : formatMicroAmount(micro, cur));
const key = (o: SupplierOption) => `${o.supplierId ?? ""}|${o.supplierName ?? ""}`;
const ISSUE: Record<string, string> = { NEEDS_CHOICE: "Choose a supplier", PREFERRED_INVALID: "Preferred supplier has no usable price", NO_USABLE_PRICE: "No usable supplier price" };

function SupplierChooser({ sku, opts, selectedKey, busy, onSelect }: { sku: string; opts: SupplierOption[]; selectedKey: string | null; busy: boolean; onSelect?: CostPanelBodyProps["onSelect"] }) {
  const [reason, setReason] = useState("");
  return (
    <div className="mt-1 rounded border border-slate-200 bg-slate-50 p-2" aria-label={`Suppliers for ${sku}`}>
      <ul className="space-y-1">
        {opts.map((o) => (
          <li key={key(o)} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs">
            <label className="flex items-center gap-1">
              <input type="radio" name={`sup-${sku}`} disabled={busy || o.status !== "USABLE" || !onSelect} checked={selectedKey === key(o)} onChange={() => onSelect?.(sku, { supplierId: o.supplierId, supplierName: o.supplierName }, reason)} />
              <span className="font-medium">{o.supplierName ?? o.supplierId ?? "(unnamed supplier)"}</span>{o.preferred ? <Status tone="info">Preferred</Status> : null}
            </label>
            <span className="tabular-nums">{price(o.priceMicro, o.currency)}</span>
            {o.fx && <span className="text-slate-600">x {o.fx.rate} ({o.fx.source}, {formatSast(o.fx.asOf)})</span>}
            <span className="tabular-nums">{o.zarUnitCents === null ? <Status tone="danger">Unusable</Status> : `= ${fmtCents(o.zarUnitCents)} / unit`}</span>
            <span className="text-slate-600">{o.lastSupplied ? `last supplied ${o.lastSuppliedValid ? o.lastSupplied.slice(0, 10) : "(date unreadable)"}` : ""}</span>
            {o.problems.filter((p) => p.blocking).map((p, i) => <span key={i} className="text-red-700">{p.message}</span>)}
          </li>
        ))}
      </ul>
      {onSelect && opts.length > 1 && <div className="mt-1 max-w-sm"><Input label="Reason (needed when changing the supplier or choosing against the preference)" value={reason} onChange={(e) => setReason(e.target.value)} /></div>}
    </div>
  );
}

function FxForm({ v, busy, onRecordFx }: { v: QuoteCostView; busy: boolean; onRecordFx?: CostPanelBodyProps["onRecordFx"] }) {
  const [f, setF] = useState({ currency: "USD", rate: "", source: "", asOf: "" });
  const rates = Object.values(v.fx);
  return (
    <div className="mt-3 rounded border border-slate-200 p-2 text-xs">
      <div className="font-medium">Exchange rates (ZAR per 1 unit) - recorded, never assumed</div>
      {!v.fxAvailable && <div className="text-amber-700">Exchange-rate snapshots are not available yet (database migration pending): only ZAR supplier prices can be used.</div>}
      {rates.length === 0 ? <div className="text-slate-600">No foreign-currency rate is recorded. A foreign supplier price stays unusable until one is.</div> : (
        <ul className="mt-1">{rates.map((r) => <li key={r.currency} className="tabular-nums">{r.currency}: {r.rate} - {r.source} - effective {formatSast(r.asOf)}</li>)}</ul>
      )}
      {v.fxAvailable && onRecordFx && (
        <div className="mt-2 grid items-end gap-2 sm:grid-cols-[5rem_6rem_1fr_11rem_auto]">
          <Input label="Currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} />
          <Input label="Rate" value={f.rate} inputMode="decimal" onChange={(e) => setF({ ...f, rate: e.target.value })} />
          <Input label="Source (provider, fixing or quote)" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} />
          <Input label="Effective (date and time)" type="datetime-local" className={DATETIME_FOCUS} value={f.asOf} onChange={(e) => setF({ ...f, asOf: e.target.value })} />
          <Button size="sm" className="min-h-11" disabled={busy || !f.rate || f.source.trim().length < 3 || !f.asOf} onClick={() => onRecordFx(f.currency, f.rate, f.source, new Date(f.asOf).toISOString())}>Record rate</Button>
        </div>
      )}
      <div className="mt-1 text-slate-600">A rate older than {v.maxRateAgeHours} hours is refused as stale. The rate used by a quotation is frozen into its estimate at approval.</div>
    </div>
  );
}

const PER_STOCK_UNIT = "Supplier prices are per stock unit (Cin7 keeps one unit per product and these supplier records state no unit of their own).";
function exceptionText(x: UnitException): string {
  const who = `${x.sku} (${x.supplier})`;
  if (x.kind === "STATED") return `${who}: Cin7 returned unit information on this price (${x.fields.join(", ")}) that this tool cannot interpret.`;
  if (x.kind === "NO_STOCK_UNIT") return `${who}: Cin7 did not return the product's stock unit.`;
  return `${who}: ${x.message}`;
}

function Declarations({ v, busy, onConfirmUnit, onAcceptIncomplete, waiverNote }: { waiverNote?: boolean; v: QuoteCostView; busy: boolean; onConfirmUnit?: CostPanelBodyProps["onConfirmUnit"]; onAcceptIncomplete?: CostPanelBodyProps["onAcceptIncomplete"] }) {
  const [unitReason, setUnitReason] = useState(""); const [exception, setException] = useState("");
  const uid = useId();
  const us = deriveUnitStatus(v.skuOptions);
  const unitWhy = busy ? "Another action is in progress." : unitReason.trim().length < 10 ? "Explain how you know (at least 10 characters) to enable this." : undefined;
  const exceptionWhy = busy ? "Another action is in progress." : exception.trim().length < 10 ? "Enter the exception reason (at least 10 characters) to enable this." : undefined;
  return (
    <div className="mt-3 grid gap-3 text-xs md:grid-cols-2">
      <div className="min-w-0 rounded border border-slate-200 p-2">
        <div className="font-medium">Unit of measure</div>
        {v.unitBasis && <div className="text-slate-700">Confirmed per stock unit by {v.unitBasis.confirmedBy} ({formatSast(v.unitBasis.confirmedAt)}): {v.unitBasis.reason}</div>}
        {!v.unitBasis && !us.exceptions.length && !us.legacySkus.length && (us.perStockUnit > 0 ? <div className="text-slate-600">{PER_STOCK_UNIT}</div> : us.noUnitProblem === 0 ? <div className="text-slate-600">{v.frozen ? "No unit-of-measure confirmation was recorded on this frozen estimate." : "No supplier prices have been read yet. The unit of each price is checked when the costs are captured."}</div> : null)}
        {us.exceptions.length > 0 && (
          <div className="text-amber-700" data-testid="uom-exceptions">
            <div>These supplier prices are unusable because their unit cannot be established:</div>
            <ul className="list-disc pl-4">{us.exceptions.map((x, i) => <li key={i}>{exceptionText(x)}</li>)}</ul>
          </div>
        )}
        {us.exceptions.some((x) => x.kind === "STATED" || x.kind === "OTHER") && <div className="mt-1 text-slate-700" data-testid="uom-not-confirmable">Confirming per stock unit does not unblock a price whose Cin7 record states a unit, pack or conversion. Correct that supplier record in Cin7 and capture the latest costs again, or add a manual estimate for the SKU, or record an incomplete-estimate exception.</div>}
        {us.legacySkus.length > 0 && <div className="mt-1 text-amber-700" data-testid="uom-legacy">This cost snapshot was captured before unit information was tracked, so the unit of these prices cannot be established ({us.legacySkus.join(", ")}). Capture the latest Cin7 costs again to apply the current rule. Capturing again replaces the recorded costs; nothing is captured automatically.</div>}
        {!v.unitBasis && (us.exceptions.length > 0 || us.legacySkus.length > 0) && us.perStockUnit > 0 && <details className="mt-1 text-slate-600"><summary className="flex min-h-11 cursor-pointer items-center">{us.perStockUnit} other supplier price{us.perStockUnit === 1 ? " is" : "s are"} per stock unit</summary><div>{PER_STOCK_UNIT}</div></details>}
        {!v.unitBasis && us.confirmableSkus.length > 0 && onConfirmUnit && !v.frozen && (
          <><div className="mt-1 text-slate-700" data-testid="uom-confirm-scope">Confirming per stock unit unblocks: {us.confirmableSkus.join(", ")}.</div><div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-end"><div className="min-w-0 max-w-2xl flex-1"><Input label="How do you know? (required)" value={unitReason} onChange={(e) => setUnitReason(e.target.value)} /></div><Button size="sm" className="min-h-11" variant="secondary" disabled={busy || unitReason.trim().length < 10} aria-describedby={unitWhy ? `${uid}-unit-why` : undefined} onClick={() => onConfirmUnit(unitReason)}>Confirm per stock unit</Button></div>
          <DisabledReason id={`${uid}-unit-why`}>{unitWhy}</DisabledReason></>
        )}
      </div>
      <div className="min-w-0 rounded border border-slate-200 p-2">
        <div className="font-medium">Incomplete estimate</div>
        {v.incompleteAccepted ? <div className="text-slate-700">Exception accepted by {v.incompleteAccepted.by} ({formatSast(v.incompleteAccepted.at)}): {v.incompleteAccepted.reason}</div> : (
          <>
            <div className="text-slate-600">Approval is refused while a captured estimate is incomplete, unless an authorised exception is recorded.</div>
            {waiverNote && !onAcceptIncomplete && !v.frozen && <div className="mt-1 text-slate-700" data-testid="waiver-manager-only">Only a Manager can record an incomplete-costing exception.</div>}
            {onAcceptIncomplete && !v.frozen && (
              <><div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-end"><div className="min-w-0 max-w-2xl flex-1"><Input label="Exception reason (required)" value={exception} onChange={(e) => setException(e.target.value)} /></div><Button size="sm" className="min-h-11" variant="secondary" disabled={busy || exception.trim().length < 10} aria-describedby={exceptionWhy ? `${uid}-exception-why` : undefined} onClick={() => onAcceptIncomplete(exception)}>Record exception</Button></div>
              <DisabledReason id={`${uid}-exception-why`}>{exceptionWhy}</DisabledReason></>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function CostPanelBody(p: CostPanelBodyProps) {
  const { v, error, note, busy, manual } = p;
  const e = v?.estimate ?? null;
  const noSkus = !!v && !v.frozen && (!e || e.lines.length === 0);
  const stale = !!v && Object.values(v.skuOptions).some((o) => o.needsRecalculation);
  const canEstimate = p.roles ? p.roles.estimator : true; // legacy cost mutations: Estimator only
  const canWaive = p.roles ? p.roles.manager : true; // the incomplete-costing waiver: Manager only
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-2">
        <PanelTitle>Cin7 latest cost - capture and margin (physical SKUs)</PanelTitle>
        {v && (v.frozen ? <Status tone="info">Frozen with the approval</Status> : <Status tone="neutral">Draft</Status>)}
      </div>
      {v && !v.frozen && !canEstimate && <p className="mt-2 text-xs text-slate-700" data-testid="cost-readonly-note">Read-only for you: capturing Cin7 costs, choosing suppliers, manual estimates, the unit basis and exchange rates are recorded by an Estimator.</p>}
      {v?.canCapture && canEstimate && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" className="min-h-11" disabled={busy || noSkus} loading={busy} onClick={() => p.onCapture(false)}>Capture latest costs from Cin7</Button>
          {noSkus && <span className="text-xs text-amber-700">No physical SKUs yet: map the packages to Cin7 SKUs in the physical scope first, then capture.</span>}
          {!noSkus && <span className="text-xs text-slate-600">Reads Cin7 only (no writes). Your supplier selections and manual estimates are kept. Changing the costs withdraws the estimator&apos;s sign-off until it is given again.</span>}
          {!noSkus && <Button size="sm" className="min-h-11" variant="secondary" disabled={busy} onClick={() => { if (typeof window === "undefined" || window.confirm("Re-read Cin7 AND discard every supplier selection you made? Manual estimates are kept.")) p.onCapture(true); }}>Capture and replace my selections</Button>}
        </div>
      )}
      {p.unsaved && <div className="mt-2"><Alert tone="warning">Unsaved changes. This estimate is a live preview of your edits (nothing is saved). Capturing or selecting supplier prices works on the SAVED draft: save first.</Alert></div>}
      <p className="mt-1 text-xs text-slate-600">Internal. Latest Supplier Price from Cin7 for every supplier, in rand. This is separate from the workbook-basis margin above; the two are not combined. {v?.note ?? ""} A missing cost is never treated as zero, FixedCost and AverageCost are never substituted, and a manual estimate is always labelled as one.</p>
      {p.loading && !v && !error && <PendingNotice label={OP.loadCosts} />}
      {error && (
        <div className="mt-2 space-y-2">
          <Alert tone="danger">{friendlyCin7Error(error)}</Alert>
          <Button size="sm" className="min-h-11" variant="secondary" disabled={busy} onClick={p.onRetry}>Try again</Button>
        </div>
      )}
      {p.busyLabel && <PendingNotice label={p.busyLabel} />}
      {note && <div className="mt-2"><Alert tone="success">{note}</Alert></div>}
      {stale && (
        <div className="mt-2 flex flex-wrap items-center gap-2"><Alert tone="warning">An exchange rate or declaration has changed since these costs were captured.</Alert>{p.onRecalculate && canEstimate && <Button size="sm" className="min-h-11" variant="secondary" disabled={busy} onClick={p.onRecalculate}>Recalculate with current rates</Button>}</div>
      )}
      {v && !v.frozen && <FxForm v={v} busy={busy} onRecordFx={canEstimate ? p.onRecordFx : undefined} />}
      {v && <Declarations v={v} busy={busy} onConfirmUnit={canEstimate ? p.onConfirmUnit : undefined} onAcceptIncomplete={canWaive ? p.onAcceptIncomplete : undefined} waiverNote={!!p.roles} />}
      {v && (!e || e.lines.length === 0 ? <p className="mt-2 text-sm text-slate-600">{v.frozen ? "No physical costs were captured before approval." : "No physical SKUs yet - resolve the package mappings first."}</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="bg-slate-100 text-left text-xs font-semibold text-slate-800"><th scope="col" className="px-2 py-1.5">SKU</th><th scope="col" className="pr-3 text-right">Qty</th><th scope="col" className="pr-3">Supplier</th><th scope="col" className="pr-3 text-right">Supplier price</th><th scope="col" className="pr-3 text-right">ZAR unit cost</th><th scope="col" className="pr-3 text-right">Total</th><th scope="col" className="pr-3">Status</th><th scope="col" /></tr></thead>
            <tbody>
              {e.lines.map((l) => {
                const so = v.skuOptions[l.sku];
                const multi = !!so && so.options.length > 0;
                return (
                  <tr key={l.sku} className="border-t border-slate-200 align-top">
                    <td className="py-1 pr-3"><span className="font-medium">{l.sku}</span><div className="text-xs text-slate-600">{l.description}</div>
                      {multi && (v.canCapture || !v.frozen) && <SupplierChooser sku={l.sku} opts={so!.options} selectedKey={so!.selection ? `${so!.selection.supplierId ?? ""}|${so!.selection.supplierName ?? ""}` : null} busy={busy} onSelect={v.canCapture && canEstimate ? p.onSelect : undefined} />}
                    </td>
                    <td className="pr-3 text-right tabular-nums">{l.quantity}</td>
                    <td className="pr-3 text-xs">{l.supplier ?? "-"}{so?.selection ? <div className="text-slate-600">{so.selection.method === "AUTO_SINGLE" ? "automatic (only supplier)" : so.selection.method === "PREFERRED" ? "preferred supplier" : `chosen by estimator${so.selection.reason ? `: ${so.selection.reason}` : ""}`}</div> : null}{!so && l.basis ? <div className="text-slate-600">{l.basis.selectionMethod === "AUTO_SINGLE" ? "automatic (only supplier)" : l.basis.selectionMethod === "PREFERRED" ? "preferred supplier" : "chosen by estimator"}</div> : null}</td>
                    <td className="pr-3 text-right text-xs tabular-nums">{l.basis ? <>{price(l.basis.originalPriceMicro, l.basis.currency)}{l.basis.fx && <div className="text-slate-600">x {l.basis.fx.rate}</div>}</> : so?.selection ? (() => { const o = so.options.find((x) => key(x) === `${so.selection!.supplierId ?? ""}|${so.selection!.supplierName ?? ""}`); return o ? <>{price(o.priceMicro, o.currency)}{o.fx && <div className="text-slate-600">x {o.fx.rate}</div>}</> : "-"; })() : "-"}</td>
                    <td className="whitespace-nowrap pr-3 text-right tabular-nums">{l.unitCostCents === null ? <Status tone="danger">Missing cost</Status> : fmtCents(l.unitCostCents)}</td>
                    <td className="whitespace-nowrap pr-3 text-right tabular-nums">{l.totalCostCents === null ? "-" : fmtCents(l.totalCostCents)}</td>
                    <td className="pr-3 text-xs">{l.status === "LATEST" ? "Cin7 supplier price" : l.status === "MANUAL" ? <span title={l.reason ?? ""}>Manual estimate: {l.reason}</span> : <span className="text-amber-700">{(l.issue && ISSUE[l.issue]) ?? "No cost"}{so?.message ? ` - ${so.message}` : ""}</span>}{l.retrievedAt ? <div className="text-slate-600">read {formatSast(l.retrievedAt)}</div> : null}</td>
                    <td>{v.canCapture && canEstimate && (l.status === "MISSING" || l.status === "MANUAL") && (l.status === "MANUAL"
                      ? <Button size="sm" className="min-h-11" variant="secondary" disabled={busy} onClick={() => p.onClearManual(l.sku)}>Remove</Button>
                      : <Button size="sm" className="min-h-11" variant="secondary" disabled={busy} onClick={() => p.onStartManual(l.sku)}>Add manual estimate</Button>)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {manual && (
        <div className="mt-3 grid items-end gap-2 sm:grid-cols-[8rem_8rem_1fr_auto]">
          <div className="text-sm font-medium">{manual.sku}</div>
          <Input label="Unit cost (R)" value={manual.rand} inputMode="decimal" onChange={(ev) => p.onManualChange({ ...manual, rand: ev.target.value })} />
          <Input label="Reason (required)" value={manual.reason} onChange={(ev) => p.onManualChange({ ...manual, reason: ev.target.value })} />
          <Button size="sm" className="min-h-11" disabled={busy || !/^\d+(\.\d{1,2})?$/.test(manual.rand.trim()) || manual.reason.trim().length < 5} onClick={p.onSaveManual}>Save</Button>
        </div>
      )}
      {e && (
        <div className="mt-3 text-sm">
          <div>Estimated physical cost: <strong className="tabular-nums">{fmtCents(e.totalCostCents)}</strong>{e.incomplete && <span className="ml-1 text-amber-700">(incomplete)</span>}</div>
          {v!.contractCents != null && <div>Contract (ex VAT): <span className="tabular-nums">{fmtCents(v!.contractCents)}</span></div>}
          {v!.complete ? <div>Margin on whole contract (delivery and installation carry no cost): <strong className="tabular-nums">{v!.marginPct}%</strong> (gross profit {fmtCents(v!.gpCents!)})</div>
            : <div className="text-amber-700">Margin is incomplete: {e.missingSkus.length ? `${e.missingSkus.length} SKU(s) have no cost` : ""}{e.missingSkus.length && e.unresolvedPackages.length ? " and " : ""}{e.unresolvedPackages.length ? `${e.unresolvedPackages.length} package(s) are not mapped to Cin7 SKUs` : ""}. A partial total is never shown as the margin.</div>}
        </div>
      )}
    </Panel>
  );
}

export function CostPanel({ quoteId, reload, unsaved, previewDraft, roles }: { quoteId: string; reload?: () => void; unsaved?: boolean; previewDraft?: QuoteDraft | null; roles?: { estimator: boolean; manager: boolean } }) {
  const [v, setV] = useState<QuoteCostView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const inFlight = useRef(false); // a ref, not state: a same-tick double click must not run the action twice
  const [manual, setManual] = useState<{ sku: string; rand: string; reason: string } | null>(null);

  // The estimate follows the UNSAVED edits (read-only server preview, same builders); an answer to an older request never overwrites a newer one.
  const latest = useRef(latestOnly());
  const draftRef = useRef(previewDraft ?? null);
  useEffect(() => { draftRef.current = previewDraft ?? null; }, [previewDraft]);
  const load = useCallback(() => {
    const mine = latest.current.next();
    getQuoteCostEstimateAction(quoteId, draftRef.current ?? undefined).then((r) => {
      if (!latest.current.isCurrent(mine)) return;
      if (r.ok && r.data) { setV(r.data); setError(null); } else setError(r.error ?? "The cost estimate could not be read.");
    });
  }, [quoteId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (previewDraft === undefined) return;
    const t = setTimeout(load, 800);
    return () => clearTimeout(t);
  }, [previewDraft, load]);
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string, label: string = OP.saveCostChange) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setBusyLabel(label); setError(null); setNote(null);
    try {
      const r = await fn();
      if (!r.ok) { setError(r.error ?? "The cost change was not recorded. Nothing was changed; you can try again."); return; }
      setNote(done); setManual(null); load(); reload?.();
    } catch {
      // The response was lost: the server may have recorded it. Re-read before suggesting anything.
      setError("We could not confirm whether this was recorded. The estimate below has been re-read; check it before trying again.");
      load();
    } finally { inFlight.current = false; setBusy(false); setBusyLabel(null); }
  };
  return (
    <CostPanelBody
      v={v} loading={!v && !error} error={error} note={note} busy={busy} busyLabel={busyLabel} manual={manual} unsaved={unsaved} roles={roles}
      onRetry={() => { setError(null); load(); }}
      onCapture={(replace) => run(() => captureLatestCostsAction(quoteId, { replaceSelections: !!replace }), "Supplier prices read from Cin7 (read-only). Select a supplier where asked. The estimator's sign-off, if any, must be given again on the new costs.", OP.fetchCin7Costs)}
      onSelect={(sku, s, reason) => run(() => selectSupplierAction(quoteId, sku, s, reason), "Supplier selected and recorded.", OP.saveSupplier)}
      onRecalculate={() => run(() => recalculateCostsAction(quoteId), "Costs recalculated under the current exchange rates.", OP.recalculateCosts)}
      onRecordFx={(c, r, s, a) => run(() => recordFxRateAction(c, r, s, a), "Exchange rate recorded. Recalculate to apply it to this estimate.")}
      onConfirmUnit={(reason) => run(() => confirmUnitBasisAction(quoteId, reason), "Recorded: supplier prices are per stock unit.")}
      onAcceptIncomplete={(reason) => run(() => acceptIncompleteCostsAction(quoteId, reason), "Exception recorded.")}
      onClearManual={(sku) => run(() => clearManualCostEstimateAction(quoteId, sku), "Manual estimate removed.")}
      onStartManual={(sku) => setManual({ sku, rand: "", reason: "" })}
      onManualChange={setManual}
      onSaveManual={() => { if (!manual) return; const [w, f = ""] = manual.rand.trim().split("."); run(() => setManualCostEstimateAction(quoteId, manual.sku, Number(w) * 100 + Number(f.padEnd(2, "0")), manual.reason), "Manual estimate recorded."); }}
    />
  );
}
