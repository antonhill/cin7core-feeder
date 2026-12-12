"use client";

import { useState, type ReactNode } from "react";
import type { BudgetQuote } from "@/newquip/grower/quote-bridge";
import type { WorkspaceBundle } from "@/lib/newquip-quotes/pricing-service";
import { DetailList } from "@/components/ui/DetailList";
import { formatZarCents } from "@/lib/format-money";
import { buildCostReview, groupCostReview, STATUS_LEGEND, type ReviewCell } from "@/newquip/quote/cost-review";

// THE ONE ITEMISED COST REVIEW (Estimator and Manager only; the caller renders it only for a cost-entitled viewer). One readable table of every supplier-costed product. Missing or unverified values are shown
// in words, never blank and never invented. The table scrolls inside its own box on a narrow screen, so the page itself never scrolls sideways.
const TONE: Record<NonNullable<ReviewCell["tone"]>, string> = { ok: "text-slate-800", open: "font-medium text-amber-900", missing: "font-semibold text-red-800" };
const cls = (c: ReviewCell): string => (c.tone ? TONE[c.tone] : "");
type Row = ReturnType<typeof buildCostReview>["rows"][number];
const safeId = (sku: string) => `cost-detail-${sku.replace(/[^A-Za-z0-9_-]/g, "_")}`;
const COLS = 9;

const Item = ({ label, value }: { label: string; value: ReactNode }) => <div className="min-w-0"><dt className="text-xs font-semibold text-slate-700">{label}</dt><dd className="mt-0.5 break-words text-sm text-slate-900">{value}</dd></div>;
// One product: a summary row, and a second tinted row (colSpan) holding the cost detail. Only a row with a missing cost starts expanded; the detail stays in the page when collapsed (hidden), so nothing is removed.
function CostRow({ r, sharedFreight }: { r: Row; sharedFreight: string | null }) {
  const [open, setOpen] = useState(r.status.tone === "missing");
  const id = safeId(r.sku);
  const note = [r.sourceNote, !sharedFreight && r.freightSource ? `Freight: ${r.freightSource}` : null].filter(Boolean).join(" ");
  return (
    <tbody className="border-b border-slate-200 align-top last:border-b-0" data-testid={`cost-review-${r.sku}`}>
      <tr>
        <th scope="row" className="sticky left-0 z-10 min-w-[12rem] max-w-[16rem] border-r border-slate-200 bg-white px-3 py-2 text-left font-normal"><span className="block font-bold text-slate-900">{r.sku}</span><span className="block text-xs text-slate-700">{r.description}</span></th>
        <td className={`min-w-[11rem] max-w-[16rem] px-3 py-2 ${r.source.tone === "missing" ? cls(r.source) : "text-slate-800"}`}>{r.sourceHead}</td>
        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{r.quantity.text}</td>
        <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${cls(r.landedUnit)}`}>{r.landedUnit.text}</td>
        <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${cls(r.totalCost)}`}>{r.totalCost.text}</td>
        <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${cls(r.selling)}`}>{r.selling.text}</td>
        <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${cls(r.margin)}`}>{r.margin.text}</td>
        <td className={`min-w-[9rem] px-3 py-2 ${cls(r.status)}`}>{r.status.text}</td>
        <td className="px-2 py-1 text-right">
          <button type="button" aria-expanded={open} aria-controls={id} aria-label={`View cost details for ${r.sku}`} onClick={() => setOpen((o) => !o)} className="inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[13px] font-semibold text-primary hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            {open ? "Hide cost details" : "View cost details"}
            <svg aria-hidden="true" viewBox="0 0 20 20" className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 8l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </td>
      </tr>
      <tr id={id} hidden={!open}>
        <td colSpan={COLS} className="border-t border-slate-200 bg-slate-50 px-3 py-3">
          <dl className="sticky left-0 grid w-[calc(100cqw-1.5rem)] gap-x-6 gap-y-3 @md:grid-cols-2 @3xl:grid-cols-3">
            <Item label="Original cost" value={<span className={`tabular-nums ${cls(r.originalCost)}`}>{r.originalCost.text}</span>} />
            <Item label="Cost date" value={<span className={cls(r.costDate)}>{r.costDate.text}</span>} />
            <Item label="Historical uplift" value={r.uplift.text} />
            <Item label="Currency conversion (FX)" value={<span className={cls(r.fx)}>{r.fx.text}</span>} />
            <Item label="Freight" value={<span className={cls(r.freight)}>{r.freight.text}</span>} />
            <Item label="Source" value={<span className={cls(r.source)}>{r.source.text}</span>} />
            {note && <Item label="Cost note" value={<span className="text-xs text-slate-800">{note}</span>} />}
            {r.statusDetail && <Item label="Verification notes" value={<span data-testid={`status-detail-${r.sku}`}>{r.statusDetail}</span>} />}
          </dl>
        </td>
      </tr>
    </tbody>
  );
}

export function CostReview({ bundle, budget }: { bundle: WorkspaceBundle; budget: BudgetQuote }) {
  const rv = buildCostReview(bundle.view, budget);
  if (rv.rows.length === 0) return null;
  const groups = groupCostReview(rv.rows);
  const cents = (c: number | null) => (c == null ? "—" : formatZarCents(c));
  // The commercial summary only ADDS figures the rows already hold (null, never partial, when any member is unknown).
  const sum = (f: (r: Row) => number | null): number | null => (rv.rows.some((r) => f(r) == null) ? null : rv.rows.reduce((a, r) => a + (f(r) as number), 0));
  const sell = sum((r) => r.sellingCents), cost = sum((r) => r.totalCostCents);
  const margin = sell != null && cost != null && sell > 0 ? `${(((sell - cost) / sell) * 100).toFixed(1)}%` : "—";
  const stats: Array<[string, string, string]> = [["Selling value ex VAT (costed products)", cents(sell), "cr-total-ex-vat"], ["Indicative margin (costed products)", margin, "cr-indicative-margin"], ["Verification", `${rv.counts.verified} of ${rv.counts.products}`, "cr-verification-summary"]];
  const heads: Array<[string, boolean]> = [["Product", false], ["Supplier", false], ["Quantity", true], ["Landed unit cost", true], ["Total cost", true], ["Selling value", true], ["Margin", true], ["Verification", false]];
  return (
    <section aria-labelledby="cr-h" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white" data-testid="cost-review">
      <div className="border-b border-slate-200 px-4 py-2.5 sm:px-5">
        <h2 id="cr-h" className="text-base font-bold">Itemised cost review <span className="font-medium text-slate-600">· {rv.counts.products} product{rv.counts.products === 1 ? "" : "s"} in {groups.length} equipment line{groups.length === 1 ? "" : "s"}</span></h2>
        <dl className="mt-2 grid grid-cols-1 divide-y divide-slate-200 rounded-lg border border-slate-200 sm:grid-cols-3 sm:divide-x sm:divide-y-0" data-testid="cost-review-summary">
          {stats.map(([l, v, t]) => <div key={l} className="px-4 py-2"><dt className="text-xs font-semibold text-slate-700">{l}</dt><dd className="text-lg font-bold tabular-nums text-slate-900" data-testid={t}>{v}</dd></div>)}
        </dl>
        <div className="mt-2" data-testid="cost-review-counts"><DetailList labelWidth="9rem" rows={[{ label: "Verified", value: rv.counts.verified, testId: "cr-count-verified" }, { label: "Needs verification", value: rv.counts.unverified, testId: "cr-count-unverified" }, { label: "Provisional", value: rv.counts.provisional, testId: "cr-count-provisional" }, { label: "Missing cost", value: rv.counts.missing, testId: "cr-count-missing" }]} /></div>
        <p className="text-xs text-slate-700">Each equipment line is one summary. Open “View cost details” for every product&apos;s Cin7 supplier price, exchange rate, freight and notes.</p>
      </div>
      <ul>
        {groups.map((g, gi) => {
          const sharedFreight = g.sharedFreightSource;
          return (
            <li key={g.key} className="border-b border-slate-200 last:border-0" data-testid={`cost-group-${gi}`}>
              <div className="px-4 pt-2.5 sm:px-5">
                <p className="text-[15px] font-semibold text-slate-900" data-testid={`cost-group-title-${gi}`}>{g.label}</p>
                <div className="mt-1" data-testid={`cost-group-summary-${gi}`}><DetailList labelWidth="9rem" rows={[
                  { label: "Products", value: g.rows.length },
                  { label: "Total cost", value: <span className="tabular-nums">{cents(g.totalCostCents)}</span> },
                  { label: "Selling value ex VAT", value: <span className="tabular-nums">{cents(g.sellingCents)}</span> },
                  { label: "Verified", value: g.counts.verified },
                  { label: "Need verification", value: g.counts.unverified + g.counts.provisional },
                  { label: "Missing cost", value: g.counts.missing > 0 ? g.counts.missing : null },
                ]} /></div>
                {g.warnings.length > 0 && <ul className="mt-0.5 space-y-0.5" data-testid={`cost-group-warnings-${gi}`}>{g.warnings.map((w) => <li key={w} className="text-[13px] font-semibold text-amber-900">{w}</li>)}</ul>}
              </div>
              <details open={g.needsAttention} className="px-4 pb-2 sm:px-5" data-testid={`cost-group-details-${gi}`}>
                <summary className="flex min-h-11 cursor-pointer items-center text-[13px] font-semibold text-primary">View cost details <span className="ml-1 font-normal text-slate-700">· {g.rows.length} {g.rows.length === 1 ? "record" : "records"}</span></summary>
                <div className="@container overflow-x-auto rounded-lg border border-slate-200" role="region" aria-label={`Supplier costs: ${g.label}. Scroll sideways for more columns.`} tabIndex={0}>
                  <table className="w-full min-w-[60rem] text-sm">
                    <thead><tr className="bg-slate-100 text-left text-xs font-semibold text-slate-800">{heads.map(([h, right], i) => <th key={h} scope="col" className={`px-3 py-2 font-semibold ${i === 0 ? "sticky left-0 z-10 border-r border-slate-200 bg-slate-100" : ""} ${right ? "text-right" : ""}`}>{h}</th>)}<th scope="col" className="px-3 py-2 text-right font-semibold"><span className="sr-only">Cost details</span></th></tr></thead>
                    {g.rows.map((r) => <CostRow key={r.sku} r={r} sharedFreight={sharedFreight} />)}
                  </table>
                </div>
                {sharedFreight && <p className="mt-1 text-xs text-slate-700" data-testid={`cost-group-freight-${gi}`}>Freight, all {g.rows.length} {g.rows.length === 1 ? "product" : "products"}: {sharedFreight}</p>}
              </details>
            </li>
          );
        })}
      </ul>
      <details className="border-t border-slate-200 px-4 py-2 text-sm sm:px-5" data-testid="status-legend" open>
        <summary className="min-h-11 cursor-pointer py-2.5 font-semibold text-slate-900">What the status labels mean</summary>
        <dl className="grid gap-x-6 gap-y-1 pb-1 sm:grid-cols-[max-content_1fr]">{STATUS_LEGEND.map(([k, v]) => <div key={k} className="contents"><dt className="font-semibold text-slate-900">{k}</dt><dd className="text-slate-800">{v}</dd></div>)}</dl>
      </details>
      <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-700 sm:px-5" data-testid="uplift-note">{rv.upliftNote}</p>
    </section>
  );
}
