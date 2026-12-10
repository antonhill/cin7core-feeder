"use client";

import { useState } from "react";
import { Status } from "@/components/ui/Status";
import { CCM_FEEDER_CAPACITY_PIGS, PIGS_PER_DRINKER } from "@/newquip/grower/rules";
import { ruleFor, ruleTableFor } from "@/lib/newquip-builder/rule-table";
import { CHARGE_LABEL, type BridgeLine, type ChargeKey } from "@/newquip/grower/quote-bridge";
import { valueKindOf, VALUE_KIND_LABEL, type ValueKind } from "@/newquip/grower/bom-view";
import { mappingControlFor } from "@/newquip/grower/mapping-access";
import { neutralPriceText } from "@/newquip/grower/pricing-source";
import { ESTIMATOR_LINE_STATUSES } from "@/newquip/quote/stage1-steps";
import type { QuoteDraft } from "@/newquip/grower/draft";
import type { QuoteEvaluation } from "@/newquip/grower/evaluate";
import type { GrowerItemKey } from "@/newquip/grower/types";
import type { BadgeTone } from "@/components/ui/Badge";
import { ProductMappingPicker } from "./ProductMappingPicker";
import { AlternativeProductChoice } from "./AlternativeProductChoice";
import { expectedSkuFor } from "@/newquip/grower/quote-bridge";
import { fmtZar, NumField, TextField } from "../fields";

// The Rep's configuration sections, shared by Stage 1 (step 3 "Equipment & options": Quantities, Charges & assumptions, Exclusions) and by Stage 2 once the quotation is with the
// Estimator. They are the SAME components, props and handlers that used to sit in Stage 2: nothing is duplicated and nothing about validation or recalculation changed. Product MAPPING and
// MANUAL QUOTATION PRICES are Estimator-owned and stay in Stage 2; Stage 1 shows them as read-only rows that name the owner. Presentation only: the server re-checks every action.

type Edit = (fn: (d: QuoteDraft) => void) => void;
const KIND_TONE: Record<ValueKind, BadgeTone> = { auto_calculated: "success", default_suggested: "info", estimator_input_required: "warning", estimator_input: "neutral" };
const neutralReason = neutralPriceText;
/** What the REP reads on a row: the quantities are theirs to enter, so "estimator input required" becomes "Quantity needed". Estimator-owned wording stays only where the Estimator owns the work (the Product column). */
const repKindLabel = (k: ValueKind, notSelected: boolean): string => (notSelected ? "NOT INCLUDED" : k === "estimator_input_required" ? "QUANTITY NEEDED" : k === "estimator_input" ? "QUANTITY ENTERED" : VALUE_KIND_LABEL[k]);
const repTreatment = (t: string): string => (t === "estimator_input" ? "you enter the quantity" : t.replace(/_/g, " "));
export const CHARGE_HELP: Record<ChargeKey, string> = {
  delivery: "Usually supplied by the courier or haulier quote: the truck price for the distance.",
  installation: "Usually from the installation team's service report: days × daily rate.",
  commissioning: "Optional. Setting up and testing the equipment on site. Leave blank if there is none: the customer sees Installation and Commissioning as ONE line, added together once.",
  concrete_slat_delivery: "Usually from the haulier's quote for the slat trucks: truck price ÷ slat weight, by distance.",
};

/**
 * The per-line decisions table. `mode="estimator"` is the Stage 2 table with the mapping chooser (Estimator-owned); `mode="rep"` is the Stage 1 "Quantities" table, where the Product cell
 * is read-only and names the owner when the Estimator still has to map the item. `quantitiesEditable` says whether the quantity inputs are live (the surrounding fieldset also disables them).
 */
export function LineDecisionsTable({ draft, ev, edit, roles, editable, mode, quantitiesEditable }: {
  draft: QuoteDraft; ev: QuoteEvaluation; edit: Edit; roles: ReadonlySet<string>; editable: boolean; mode: "rep" | "estimator"; quantitiesEditable: boolean;
}) {
  const cfg = draft.config;
  const rules = ruleTableFor(draft); // the quotation's own (pinned) rule table when it has one
  const budget = ev.budget;
  const bridgeByKey = new Map<string, BridgeLine>((budget?.lines ?? []).map((b) => [b.itemKey, b]));
  const rep = mode === "rep";
  return (
    <div className="mt-4 max-w-full overflow-x-auto">
      <table className={`w-full text-left text-sm max-sm:block ${rep ? "sm:min-w-[760px]" : "sm:min-w-[1080px]"}`} aria-label={rep ? "Quantities per room" : "Line decisions"}>
        <thead className="max-sm:sr-only">
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-600">
            <th scope="col" className="py-2 pr-3">Item</th><th scope="col" className="py-2 pr-3">Basis</th><th scope="col" className="py-2 pr-3">Quantity per room</th><th scope="col" className="py-2 pr-3 text-right">Project qty</th>
            <th scope="col" className="py-2 pr-3">Product</th>{!rep && <th scope="col" className="py-2 pr-3 text-right">Line total (ex VAT)</th>}<th scope="col" className="py-2">Status</th>
          </tr>
        </thead>
        <tbody className="max-sm:block">
          {ev.calc.lines.map((l) => {
            const rule = ruleFor(rules, l.itemKey);
            const b = bridgeByKey.get(l.itemKey);
            const kind = valueKindOf(l);
            const k = l.itemKey as GrowerItemKey;
            const optionalOff = l.basis === "not_selected" && !l.exclusionReason;
            const mapControl = mappingControlFor(l.itemKey, l.basis, roles, editable);
            const estimatorOwned = !!b && !b.sku && ESTIMATOR_LINE_STATUSES.has(b.status);
            return (
              <tr key={l.itemKey} className={`border-b border-slate-100 align-top max-sm:block max-sm:py-2 ${l.exclusionReason ? "bg-amber-50" : optionalOff ? "bg-slate-50" : ""}`}>
                <td className="py-3 pr-3 max-sm:block max-sm:py-1"><div className="font-medium text-slate-900">{l.label}</div><div className="font-mono text-xs text-slate-600">{l.ruleId}</div>
                  {l.exclusionReason && <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-amber-900"><Status tone="warning">Excluded</Status>{l.exclusionReason}</div>}
                  {optionalOff && <div className="mt-1"><Status tone="neutral">Not selected</Status></div>}</td>
                <td data-label="Basis" className="py-3 pr-3 max-sm:block max-sm:before:block max-sm:before:text-xs max-sm:before:font-semibold max-sm:before:text-slate-600 max-sm:before:content-[attr(data-label)] max-sm:py-1"><Status tone={l.overrideState === "manual_override" ? "warning" : KIND_TONE[kind]}>{l.overrideState === "manual_override" ? "OVERRIDE" : rep ? repKindLabel(kind, optionalOff) : VALUE_KIND_LABEL[kind]}</Status>
                  <div className="mt-1 text-xs text-slate-600">{rep ? repTreatment(rule.treatment) : rule.treatment.replace(/_/g, " ")}</div></td>
                <td data-label="Quantity per room" className="py-3 pr-3 sm:min-w-[230px] max-sm:block max-sm:before:block max-sm:before:text-xs max-sm:before:font-semibold max-sm:before:text-slate-600 max-sm:before:content-[attr(data-label)] max-sm:py-1">
                  {rule.estimatorEntry && l.basis !== "not_selected" && (
                    quantitiesEditable ? <NumField label="" ariaLabel={`Quantity per room for ${l.label}`} value={cfg.estimatorQuantities?.[k] ?? null} onChange={(v) => edit((d) => { d.config.estimatorQuantities = { ...d.config.estimatorQuantities }; if (v == null) delete d.config.estimatorQuantities[k]; else d.config.estimatorQuantities[k] = v; })}
                      hint={l.itemKey === "feeder" ? `Capacity ${CCM_FEEDER_CAPACITY_PIGS} pigs/feeder · ${cfg.pigsPerRoom} pigs/room. You confirm the number.` : l.itemKey === "cup_drinker" ? `Suggested ${l.suggestedQuantityPerRoom ?? "—"} (${cfg.pigsPerRoom} ÷ ${PIGS_PER_DRINKER}, unrounded). You confirm the number.` : l.itemKey === "flex_auger" ? "Number of M75 systems per room (client preference)" : "Enter the quantity"} />
                      : <span className="tabular-nums text-slate-800" data-testid={`qty-readonly-${l.itemKey}`}>{cfg.estimatorQuantities?.[k] ?? <span className="text-amber-800">not entered</span>}</span>
                  )}
                  {l.itemKey === "penning_package" && <span className="text-slate-700">{l.quantityPerRoom == null ? <span className="text-amber-700">{l.inputRequired ?? "Enter the running metres in step 3"}</span> : `${l.quantityPerRoom} rm`}</span>}
                  {!rule.estimatorEntry && rule.defaultCompute && (
                    <div className="space-y-1">
                      <div className="text-xs text-slate-600">Default <strong>{l.defaultQuantityPerRoom ?? "—"}</strong>{l.itemKey === "led_light" ? " = ceil(area ÷ 25)" : " = 1 per feeder"}</div>
                      {quantitiesEditable ? <NumField label="" ariaLabel={`Quantity override for ${l.label}`} placeholder="Override (blank = default)" value={cfg.quantityOverrides?.[k] ?? null} onChange={(v) => edit((d) => { d.config.quantityOverrides = { ...d.config.quantityOverrides }; if (v == null) delete d.config.quantityOverrides[k]; else d.config.quantityOverrides[k] = v; })} />
                        : cfg.quantityOverrides?.[k] != null && <span className="text-xs text-slate-800">Override {cfg.quantityOverrides[k]}</span>}
                      {quantitiesEditable && cfg.quantityOverrides?.[k] != null && (
                        <TextField label="" ariaLabel={`Reason for the override of ${l.label}`} placeholder="Reason for the override (required)" value={cfg.quantityOverrideReasons?.[k] ?? ""} onChange={(v) => edit((d) => { d.config.quantityOverrideReasons = { ...d.config.quantityOverrideReasons, [k]: v }; })} />
                      )}
                    </div>
                  )}
                  {l.basis === "not_selected" && !l.exclusionReason && <span className="text-xs text-slate-700">Optional equipment is not included. Choose “Included” above to add it.</span>}
                </td>
                <td data-label="Project qty" className="py-3 pr-3 text-right tabular-nums max-sm:block max-sm:before:block max-sm:before:text-xs max-sm:before:font-semibold max-sm:before:text-slate-600 max-sm:before:content-[attr(data-label)] max-sm:py-1 max-sm:text-left">{l.projectQuantity ?? "—"}</td>
                <td data-label="Product" className="py-3 pr-3 text-xs text-slate-700 max-sm:block max-sm:before:block max-sm:before:text-xs max-sm:before:font-semibold max-sm:before:text-slate-600 max-sm:before:content-[attr(data-label)] max-sm:py-1">{rep ? (
                  b?.sku ? (b.mappingSource === "catalogue_default" ? <span data-testid={`catalogue-default-${l.itemKey}`}>{b.sku} <span className="text-slate-600">· standard product, selected automatically</span></span> : b.sku) : estimatorOwned ? <span className="text-amber-800" data-testid={`owner-row-${l.itemKey}`}>Estimator product choice needed: {l.label}</span> : b?.pricedBy === "penning_rate" ? "Pig-size / running-metre basis" : b?.pricedBy === "estimator_input" ? "Priced from your system price" : b?.pricedBy === "estimator_resolution" ? "Estimator-resolved" : "—"
                ) : mapControl === "chooser" ? (
                  <div className="min-w-[280px]" data-testid={`mapping-chooser-${l.itemKey}`}>
                    <ProductMappingPicker label={l.label} value={draft.estimator.confirmedMappings[l.itemKey]}
                      onChange={(sku) => edit((d) => { if (sku) d.estimator.confirmedMappings[l.itemKey] = sku; else delete d.estimator.confirmedMappings[l.itemKey]; })} />
                  </div>
                ) : mapControl === "alternative" ? (
                  <div className="min-w-[280px]">
                    <div>{b?.sku ?? "—"}</div>
                    <AlternativeProductChoice itemKey={k} standardSku={expectedSkuFor(k, cfg.feederVariant) ?? undefined} value={draft.estimator.confirmedMappings[l.itemKey]}
                      onChange={(sku) => edit((d) => { if (sku) d.estimator.confirmedMappings[l.itemKey] = sku; else delete d.estimator.confirmedMappings[l.itemKey]; })} />
                  </div>
                ) : mapControl === "waiting_for_estimator" && !b?.sku ? <span className="text-amber-800">Awaiting an Estimator to choose the Cin7 product.</span> : b?.sku ?? (b?.pricedBy === "penning_rate" ? "Pig-size / running-metre basis" : b?.pricedBy === "estimator_input" ? "Estimator-priced system" : b?.pricedBy === "estimator_resolution" ? "Estimator-resolved" : "—")}</td>
                {!rep && <td data-label="Line total (ex VAT)" className="whitespace-nowrap py-3 pr-3 text-right tabular-nums max-sm:block max-sm:before:block max-sm:before:text-xs max-sm:before:font-semibold max-sm:before:text-slate-600 max-sm:before:content-[attr(data-label)] max-sm:py-1 max-sm:text-left">{b?.revenueExTax != null ? fmtZar(b.revenueExTax) : "—"}</td>}
                <td className="py-3 text-xs max-sm:block max-sm:py-1">{b ? (b.status === "priced" ? <span className="text-emerald-800"><span aria-hidden>✓ </span>Priced</span> : b.status === "not_selected" ? "" : <span className="text-amber-800">{rep ? neutralReason(b.reason).replace(/^Estimator input required — /, "Quantity needed: ") : neutralReason(b.reason)}</span>) : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Delivery / installation / slat-delivery charges, the M75 system price and the frozen assumptions (the Rep's "Charges & assumptions"). */
export function ChargesSection({ draft, edit }: { draft: QuoteDraft; edit: Edit }) {
  return (
    <>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {(["delivery", "installation", "commissioning", "concrete_slat_delivery"] as ChargeKey[]).map((c) => (
          <NumField key={c} label={CHARGE_LABEL[c]} ariaLabel={`${CHARGE_LABEL[c]} charge (R ex VAT)`} unit="R" hint={CHARGE_HELP[c]} value={draft.estimator.charges[c] ?? null} onChange={(v) => edit((d) => { d.estimator.charges = { ...d.estimator.charges, [c]: v }; })} />
        ))}
        <NumField label="M75 system price (per system)" ariaLabel="M75 system price per system (R ex VAT)" unit="R per system" hint="You enter this price (it is not looked up), usually from the supplier quote. NQ3132 is not priced separately." value={draft.estimator.unitPrices.flex_auger ?? null} onChange={(v) => edit((d) => { d.estimator.unitPrices = { ...d.estimator.unitPrices, flex_auger: v }; })} />
      </div>
      <label className="mt-4 flex max-w-3xl flex-col gap-1 text-sm">
        <span className="font-medium text-slate-700">Assumptions (frozen with the quote)</span>
        <textarea value={draft.estimator.assumptions} onChange={(e) => edit((d) => { d.estimator.assumptions = e.target.value; })} rows={3} className="rounded-md border border-slate-300 p-2 text-sm" />
      </label>
    </>
  );
}

/** Customer-driven exclusions with their required reasons. */
export function ExclusionsSection({ draft, ev, edit }: { draft: QuoteDraft; ev: QuoteEvaluation; edit: Edit }) {
  const cfg = draft.config;
  const rules = ruleTableFor(draft);
  return (
    <>
      <p className="mt-2 text-xs text-slate-600">Exclude only at the customer&apos;s request. The reason is frozen in the baseline.</p>
      <ul className="mt-3 grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {ev.calc.lines.filter((l) => !ruleFor(rules, l.itemKey).optionalKey).map((l) => {
          const k = l.itemKey as GrowerItemKey;
          const on = cfg.exclusions?.[k] !== undefined;
          return (
            <li key={l.itemKey} className={`rounded-md border px-3 py-2 text-sm ${on ? "border-amber-400 bg-amber-50" : "border-slate-200 bg-white"}`}>
              <div className="flex items-center justify-between gap-3">
                <label className="flex min-h-11 items-center gap-2 text-slate-800"><input type="checkbox" className="size-6" checked={on} onChange={(e) => edit((d) => { d.config.exclusions = { ...d.config.exclusions }; if (e.target.checked) d.config.exclusions[k] = ""; else delete d.config.exclusions[k]; })} /> Exclude {l.label.split(" (")[0]}</label>
                <span className={`text-xs font-semibold ${on ? "text-amber-900" : "text-slate-600"}`} aria-hidden>{on ? "! Excluded" : "Included"}</span>
              </div>
              {on && <div className="mt-2"><TextField label="" ariaLabel={`Exclusion reason for ${l.label}`} placeholder="Reason (required)" value={cfg.exclusions?.[k] ?? ""} onChange={(v) => edit((d) => { d.config.exclusions = { ...d.config.exclusions, [k]: v }; })} hint={(cfg.exclusions?.[k] ?? "").trim() ? undefined : "A reason is required before this can be saved."} /></div>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * A collapsible section of a step with a one-line status chip. Closed with its summary when complete, OPEN by default only when it needs attention; the viewer's own toggle always wins.
 * The content stays mounted either way (a closed <details> keeps its inputs and requests).
 */
export function CollapsibleSection({ title, chip, attention, testId, children }: { title: string; chip: string; attention: boolean; testId: string; children: React.ReactNode }) {
  const [user, setUser] = useState<boolean | null>(null);
  const open = user ?? attention;
  return (
    <details className="min-w-0 max-w-full" open={open} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== open) setUser(o); }} data-testid={testId}>
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-semibold uppercase tracking-wide text-slate-800">{title}</span>
        <span className={`inline-flex min-w-0 max-w-full items-start gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold ${attention ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-800"}`} data-tone={attention ? "warning" : "success"}><span aria-hidden>{attention ? "!" : "✓"}</span><span className="min-w-0">{chip}</span></span>
      </summary>
      {children}
    </details>
  );
}
