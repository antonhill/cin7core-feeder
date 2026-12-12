"use client";
// ONE pricing-status summary (replaces the repeated warning banners). Amber for provisional or incomplete pricing (information, not an error); red is NOT used here: it is reserved for genuine errors or blocked
// actions elsewhere. Rep-safe: selling prices, labels, quantities and plain wording only (never a product code, cost, rate, freight or margin). The detail is expandable.
import { fmtZar } from "../fields";
import type { BudgetPricingView } from "@/newquip/grower/budget-pricing";
import { incompleteEstimateText } from "@/newquip/grower/incomplete-estimate";

// Layout (UI hotfix): the estimated total is a large figure under its own label, the counts sit beneath it as labelled numbers, and the explanation and the UAT-preset warning are compact notes. Amber marks only a
// callout the Rep can act on (provisional or incomplete pricing, the preset warning); a fully priced estimate has no coloured box at all.
const callout = "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950";

export function PricingStatusSummary({ view, warning, signedOff = false, submittedExVat = null, titled = false, submittedByItem = null }: { view: BudgetPricingView | undefined; /** The submitted (standard-evaluation) selling amount per item, ex VAT: lets the comparison say what the SAME provisional lines carry in the submitted amount. */ submittedByItem?: Readonly<Record<string, number>> | null; warning?: string | null; /** The Estimator's sign-off matches the current quotation. */ signedOff?: boolean; /** The amount submitted for approval (ex VAT), when there is one: the estimate is then compared with it in words. */ submittedExVat?: number | null; /** Say plainly that this is a SECONDARY estimate (the page's primary amount is the submitted one). */ titled?: boolean }) {
  if (!view) return null;
  const { counts } = view;
  const unpriced = view.incomplete; // no total is available (an unpriced item, or any other open blocker)
  const subtotal = unpriced ? view.subtotalExVat : (view.estimatedTotalExVat as number);
  const label = unpriced ? "Priced subtotal ex VAT" : counts.provisional > 0 ? (titled ? "Budget estimate, provisional (ex VAT)" : "Provisional estimate ex VAT") : titled ? "Budget estimate (ex VAT)" : "Estimated total ex VAT";
  const gap = !unpriced && submittedExVat != null ? Math.round(((view.estimatedTotalExVat as number) - submittedExVat) * 100) / 100 : 0;
  const provLines = view.lines.filter((l) => l.state === "provisional" && l.amountExVat != null);
  const provBudget = provLines.reduce((a, l) => a + (l.amountExVat as number), 0);
  const provSubmitted = submittedByItem ? provLines.reduce((a, l) => a + (submittedByItem[l.itemKey] ?? 0), 0) : null;
  const provWhy = counts.provisional <= 0 ? "" : provSubmitted != null && provSubmitted > 0
    ? `: it prices ${counts.provisional} provisional line${counts.provisional === 1 ? "" : "s"} at ${fmtZar(provBudget)} from the Budget basis, while the submitted amount carries the same line${counts.provisional === 1 ? "" : "s"} at ${fmtZar(provSubmitted)}`
    : `: it prices ${counts.provisional} provisional line${counts.provisional === 1 ? "" : "s"} that the submitted amount does not include`;
  const compare = gap !== 0 && submittedExVat != null ? `The amount submitted is ${fmtZar(submittedExVat)} ex VAT. This estimate is ${fmtZar(Math.abs(gap))} ${gap > 0 ? "higher" : "lower"}${provWhy}.` : null;
  const explain = unpriced
    ? view.unpricedItems.length > 0
      ? `A total is not available: ${view.unpricedItems.length} item${view.unpricedItems.length === 1 ? " has" : "s have"} no price yet.`
      : "A total is not available while pricing is still under review."
    : counts.provisional > 0
      ? `${fmtZar(view.estimatedTotalIncVat as number)} inc VAT. ${counts.provisional} line${counts.provisional === 1 ? " is" : "s are"} provisional and most likely to change.`
      : `Every line is priced; ${signedOff ? "the Estimator has signed it off" : "the Estimator still verifies it"}.`;
  return (
    <div className="space-y-3" data-testid="pricing-status" data-state={unpriced ? "incomplete" : counts.provisional > 0 ? "provisional" : "priced"}>
      <div data-testid="pricing-status-headline">
        <p className="text-sm text-slate-700">{label}</p>
        <p className="mt-1 text-4xl font-bold tabular-nums tracking-tight text-slate-900" data-testid="pricing-status-total">{fmtZar(subtotal)}</p>
        <p className="mt-1 text-sm text-slate-700">{explain}</p>
        {compare && <p className="mt-1 text-sm font-medium text-slate-900" data-testid="estimate-vs-submitted">{compare}</p>}
        <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-800" data-testid="pricing-status-counts"><span><b className="tabular-nums">{counts.priced}</b> priced</span><span><b className="tabular-nums">{counts.provisional}</b> provisional</span><span><b className="tabular-nums">{counts.unpriced}</b> unpriced</span></p>
      </div>
      {(warning || unpriced || counts.provisional > 0) && (
        <div className={callout}>
          {warning && <p className="font-medium" data-testid="demo-quantity-notice">{warning}</p>}
          {(unpriced || counts.provisional > 0) && <p className={warning ? "mt-1 text-xs" : "text-xs"}>{signedOff ? "These are estimates, not a final quotation." : "These are estimates, not verified prices or a final quotation."}</p>}
        </div>
      )}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-slate-800 underline">Show the detail</summary>
        <div className="mt-2 space-y-4" data-testid="pricing-status-detail">
          {counts.provisional > 0 && (
            <LineTable title="Provisional (priced from the best information available; most likely to change)" testId="provisional-lines"
              rows={view.lines.filter((l) => l.state === "provisional").map((l) => ({ key: l.itemKey, label: l.label, qty: l.quantity, amount: fmtZar(l.amountExVat ?? 0), note: l.note }))} />
          )}
          {counts.unpriced > 0 && (
            <LineTable title={incompleteEstimateText(counts.unpriced)} testId="unpriced-lines"
              rows={view.lines.filter((l) => l.state === "unpriced").map((l) => ({ key: l.itemKey, label: l.label, qty: l.quantity, amount: "—", note: `${l.note}.${l.nextStep ? ` ${l.nextStep}` : ""}` }))} />
          )}
          <LineTable title={`Priced (${counts.priced})`} testId="priced-lines"
            rows={view.lines.filter((l) => l.state === "priced").map((l) => ({ key: l.itemKey, label: l.label, qty: l.quantity, amount: fmtZar(l.amountExVat ?? 0), note: null }))} />
        </div>
      </details>
    </div>
  );
}

/** Item / Quantity / Amount (ex VAT) rows: quantities and amounts right-aligned, the reason beneath the item it describes. */
function LineTable({ title, testId, rows }: { title: string; testId: string; rows: ReadonlyArray<{ key: string; label: string; qty: number | null; amount: string; note: string | null }> }) {
  return (
    <div>
      <p className="text-sm font-medium text-slate-900">{title}</p>
      <div className="mt-1 overflow-hidden rounded-md border border-slate-200" data-testid={testId}>
        <table className="w-full table-fixed text-sm">
          <colgroup><col style={{ width: "58%" }} /><col style={{ width: "14%" }} /><col style={{ width: "28%" }} /></colgroup>
          <thead><tr className="border-b border-slate-300 bg-slate-100 text-xs font-semibold text-slate-800"><th scope="col" className="px-3 py-2 text-left">Item</th><th scope="col" className="border-l border-slate-200 px-3 py-2 text-right">Qty</th><th scope="col" className="border-l border-slate-200 px-3 py-2 text-right">Amount (ex VAT)</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.key} className="border-b border-slate-200 align-top last:border-0">
              <td className="px-3 py-2"><span className="font-medium text-slate-900">{r.label}</span>{r.note && <span className="mt-0.5 block text-xs text-slate-600">{r.note}</span>}</td>
              <td className="border-l border-slate-200 px-3 py-2 text-right tabular-nums">{r.qty ?? "—"}</td>
              <td className="border-l border-slate-200 px-3 py-2 text-right tabular-nums">{r.amount}</td>
            </tr>))}</tbody>
        </table>
      </div>
    </div>
  );
}
