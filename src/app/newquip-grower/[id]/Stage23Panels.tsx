"use client";

import { manualReasonText } from "@/newquip/quote/estimator-workspace";
import { NQ_TABLE, Section, ValueRows } from "@/components/ui/Section";
import { Status } from "@/components/ui/Status";
import { formatSast } from "@/lib/approvals/time";
import { QUOTE_TYPE_LABEL } from "@/newquip/grower/pricing-source";
import { CHARGE_LABEL, type ChargeKey } from "@/newquip/grower/quote-bridge";
import type { QuoteDraft } from "@/newquip/grower/draft";
import type { FinalReviewItem } from "@/newquip/quote/stage23-wizard";
import type { WizardRole } from "@/newquip/quote/wizard-contract";
import { fmtCents, fmtZar } from "../fields";

// Read-only presentation for Stages 2 and 3 (UX-006i2): the Rep's submitted information as a compact summary, the Final review checklist and the Estimator's result for the Manager. Everything
// here is derived from facts the page already holds; nothing edits, saves or authorises anything, and nothing imports a server action or a store. Cost and margin appear only where the page
// passes them, which it does only for a viewer with cost visibility.

export const OPTIONAL_NAMES: Record<string, string> = {
  controller: "Thomas-CL1 controller", silo_weighing: "Silo weighing", control_panel: "Control panel", emergency_windows: "Emergency windows", pad_cooling: "Pad cooling", cone_fans: "Cone fans", manure_plug: "Manure plugs",
};

/** The owner of the next action, as a small tag. */
export function OwnerTag({ role }: { role: WizardRole | null }) {
  return role ? <span className="rounded-md border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-xs font-semibold text-slate-800" data-testid="next-owner">{role}</span> : null;
}

export interface RepSummaryProps {
  draft: QuoteDraft;
  /** The quotation is with the Estimator (or later): what the Rep submitted. Otherwise it is the Rep's work in progress. */
  submitted: boolean;
  revision: number;
  floorAreaM2: number | null;
  totalCents: number | null;
  quantities: ReadonlyArray<{ label: string; qty: number }>;
  confirmed: { cents: number | null; by: string | null; at: string | null };
}

function Cell({ name, className = "", children }: { name: string; className?: string; children: React.ReactNode }){
  return (
    <div className={`min-w-0 ${className}`}><dt className="text-xs font-semibold text-slate-700">{name}</dt><dd className="mt-0.5 break-words text-sm font-medium text-slate-900">{children}</dd></div>
  );
}

/** "Submitted by the Rep": headline facts always visible, the detail collapsible. Read-only, shown once at the top of Stage 2 (and in the Manager's workspace). */
export function RepSubmittedSummary({ draft, submitted, revision, floorAreaM2, totalCents, quantities, confirmed }: RepSummaryProps) {
  const cfg = draft.config;
  const extras = Object.entries(cfg.optionalEquipment).filter(([, on]) => on).map(([k]) => OPTIONAL_NAMES[k] ?? k);
  const excluded = Object.entries(cfg.exclusions ?? {});
  const charges = (["delivery", "installation", "commissioning", "concrete_slat_delivery"] as ChargeKey[]).map((c) => [CHARGE_LABEL[c], draft.estimator.charges[c]] as const).filter(([, v]) => v != null);
  const m75 = draft.estimator.unitPrices.flex_auger;
  const conf = confirmed.cents != null
    ? `${fmtCents(confirmed.cents)} confirmed by ${confirmed.by?.trim() || "the customer contact"}${confirmed.at ? ` on ${formatSast(confirmed.at)}` : ""}`
    : null;
  const room = cfg.lengthM && cfg.widthM ? `${cfg.lengthM} m × ${cfg.widthM} m${floorAreaM2 == null ? "" : ` (${Math.round(floorAreaM2 * 1000) / 1000} m²)`} · ${cfg.rooms || 0} rooms` : "—";
  const label = submitted ? "Submitted by the Rep" : "From the Rep (not submitted yet)";
  return (
    <Section title={label} testId="rep-summary" className="mt-2">
      {/* A label/value grid of the headline facts (read-only); the full detail opens from the Details control beside the revision. */}
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Cell name="Customer">{draft.customerName.trim() || "—"}</Cell>
        <Cell name="Site">{draft.siteName.trim() || "—"}</Cell>
        <Cell name={submitted ? "Submitted total (ex VAT)" : "Quote total (ex VAT)"}><span className="tabular-nums" data-testid="rep-summary-total">{totalCents == null ? "—" : fmtCents(totalCents)}</span></Cell>
        <Cell name="Customer confirmation" className="sm:col-span-2"><span data-testid="rep-summary-confirmation">{conf ?? <span className="font-normal text-slate-700">Not recorded yet</span>}</span></Cell>
      </dl>
      <details data-testid="rep-summary-detail" className="mt-3 border-t border-slate-200 pt-1">
        <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-4 gap-y-0.5 text-sm">
          <span><span className="text-xs font-semibold text-slate-700">Revision </span><span className="font-medium tabular-nums text-slate-900">{revision}</span></span>
          <span className="font-semibold text-primary">Details</span>
        </summary>
        <div className="mt-2 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div><h3 className="text-sm font-semibold text-slate-900">Site &amp; measurements</h3>
            <p className="mt-1 text-sm text-slate-800">{QUOTE_TYPE_LABEL[draft.quoteType]} pricing · {room}</p>
            <p className="text-sm text-slate-800">{cfg.totalPens || 0} pens ({cfg.hospitalPens || 0} hospital) · {cfg.pigsPerRoom || 0} pigs per room</p></div>
          <div><h3 className="text-sm font-semibold text-slate-900">Selected equipment</h3>
            <p className="mt-1 text-sm text-slate-800">Feeder: {cfg.feederVariant === "WINDOW" ? "with window" : "standard"} · Penning: {cfg.penningPigSize ? cfg.penningPigSize.toLowerCase() : "not chosen"}</p>
            <p className="text-sm text-slate-800">{extras.length ? `Included: ${extras.join(", ")}` : "No optional equipment included"}</p></div>
          <div><h3 className="text-sm font-semibold text-slate-900">Quantities (whole project)</h3>
            <p className="mt-1 text-sm text-slate-800">{quantities.length ? quantities.map((q) => `${q.label} ${q.qty}`).join(" · ") : "—"}</p></div>
          <div><h3 className="text-sm font-semibold text-slate-900">Charges</h3>
            <p className="mt-1 text-sm text-slate-800">{charges.length || m75 != null ? [...charges.map(([k, v]) => `${k} ${fmtZar(v as number)}`), ...(m75 != null ? [`M75 system ${fmtZar(m75)}`] : [])].join(" · ") : "—"}</p>
            {draft.estimator.assumptions.trim() && <p className="text-sm text-slate-800">Assumptions: {draft.estimator.assumptions}</p>}</div>
          <div><h3 className="text-sm font-semibold text-slate-900">Exclusions</h3>
            <p className="mt-1 text-sm text-slate-800">{excluded.length ? excluded.map(([k, r]) => `${k.replace(/_/g, " ")}${r.trim() ? ` (${r.trim()})` : ""}`).join(" · ") : "None"}</p></div>
        </div>
      </details>
    </Section>
  );
}

/** The compact readiness checklist of the Final review step. */
export function FinalReviewChecklist({ items }: { items: FinalReviewItem[] }) {
  return (
    <ul className="mt-3 space-y-2" aria-label="Final review checklist" data-testid="final-review-checklist">
      {items.map((x) => (
        <li key={x.id} data-check={x.id} className="flex items-start gap-2 text-sm">
                    <span className="min-w-0"><span className="font-medium text-slate-900">{x.label}</span>{" "}<span className={`text-xs font-semibold ${x.met ? "text-slate-800" : "rounded-md bg-amber-50 px-1.5 py-0.5 text-amber-900"}`} data-testid={`final-check-${x.id}`}>{x.met ? "Met" : "Not met"}</span>
            {x.detail && <span className="block text-xs text-slate-700">{x.detail}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

export interface EstimatorResultProps {
  signedOffBy: string | null; signedOffAt: string | null; signoffCurrent: boolean;
  totalCents: number | null; confirmedCents: number | null;
  /** Cost and margin headline: passed ONLY for a viewer with cost visibility. */
  costing: { estimatedCost: number; marginPct: number | null } | null;
  /** Manual quotation prices in use (an exception to the price source). */
  priceExceptions: ReadonlyArray<{ label: string; unitPrice: number; reason: string; by?: string; at?: string }>;
  /** Cost overrides: passed ONLY for a viewer with cost visibility. */
  costOverrides: ReadonlyArray<{ label: string; costCents: number; reason: string; by?: string }> | null;
  /** Prices and the Estimator's free-text reasons are shown ONLY to a viewer with cost visibility; anyone else sees which lines are manually priced and by whom, nothing more. */
  showPriceDetail: boolean;
  /** The margin is incomplete or unknown (cost-visible viewers only): a visible flag, never a block. */
  marginUnknown: boolean;
  /** Costed lines with no cost when the PROJECT margin is incomplete (null = complete or not shown). */
  missingCostLines: number | null;
  /** Lines the Estimator prices by design (no supplier cost): they keep the margin indicative but are not "missing cost". */
  estimatorPricedLines?: number;
  /** The three largest lines by selling value (cost-visible viewers only), so an implausible line is noticeable. */
  largestLines: ReadonlyArray<{ label: string; amount: number }> | null;
}

/** The Estimator's result, one card for every role that reads it (Estimator and Manager): aligned label/value rows, the margin caveat, the pricing exceptions and the largest lines as compact tables. */
export function EstimatorResult(p: EstimatorResultProps) {
  const match = p.totalCents != null && p.confirmedCents != null && p.totalCents === p.confirmedCents;
  const indicative = !!(p.missingCostLines || p.marginUnknown);
  const noExceptions = p.priceExceptions.length === 0 && (!p.costOverrides || p.costOverrides.length === 0);
  const evidenceLine = (parts: Array<string | undefined | false>) => parts.filter(Boolean).join(" · ");
  return (
    <Section title="Estimator result" className="min-w-0">
      <ValueRows testId="estimator-result" rows={[
        { label: "Quote total (ex VAT)", value: p.totalCents == null ? "—" : fmtCents(p.totalCents), strong: true },
        { label: "Customer-confirmed amount", value: <>{p.confirmedCents == null ? "—" : fmtCents(p.confirmedCents)} {p.confirmedCents != null && p.totalCents != null && <Status tone={match ? "success" : "danger"}>{match ? "Matches the total" : "Does not match the total"}</Status>}</> },
        ...(p.costing ? [
          { label: "Estimated cost", value: <span data-testid="result-costing">{fmtZar(p.costing.estimatedCost)}</span> },
          { label: indicative ? "Indicative margin (price-list basis)" : "Margin (costed scope)", value: <span data-testid="result-margin">{p.costing.marginPct == null ? "N/A" : `${+p.costing.marginPct.toFixed(2)}%`}</span> },
        ] : []),
        { label: "Estimator sign-off", value: <span data-testid="result-signoff">{p.signedOffBy ? `${p.signedOffBy}${p.signedOffAt ? `, ${formatSast(p.signedOffAt)}` : ""}${p.signoffCurrent ? "" : " (out of date)"}` : <span className="font-normal text-slate-700">Not signed off yet</span>}</span> },
      ]} />
      {p.marginUnknown && <div className="mt-3"><Status tone="warning">Margin: incomplete or unknown</Status> <span className="text-sm text-slate-800" data-testid="margin-flag">{p.missingCostLines ? `${p.missingCostLines} costed line${p.missingCostLines === 1 ? " has" : "s have"} no cost, so project margin is not available; the percentage shown is indicative (price-list basis). ` : (p.estimatorPricedLines ?? 0) > 0 ? `${p.estimatorPricedLines} line${p.estimatorPricedLines === 1 ? " is" : "s are"} Estimator-priced (no supplier cost by design), so the margin shown is indicative (price-list basis). ` : "Some costs are missing, so the margin cannot be relied on. "}Look at the lines below before deciding.</span></div>}
      <div className="mt-4 border-t border-slate-200 pt-3" data-testid="result-exceptions">
        <h3 className="text-sm font-semibold text-slate-900">Pricing exceptions</h3>
        {noExceptions ? <p className="mt-1 text-sm text-slate-800">None: every line is priced from the approved price source.</p> : (
          <>
            <div className={`mt-2 ${NQ_TABLE.wrap}`}>
              <table className={NQ_TABLE.table}>
                <thead><tr className={NQ_TABLE.head}><th scope="col" className={NQ_TABLE.th}>Item</th><th scope="col" className={NQ_TABLE.th}>Basis</th>{p.showPriceDetail && <><th scope="col" className={NQ_TABLE.thRight}>Price ex VAT</th><th scope="col" className={NQ_TABLE.th}>Evidence</th></>}</tr></thead>
                <tbody>
                  {p.priceExceptions.map((e) => (
                    <tr key={`p:${e.label}`} className={NQ_TABLE.row}>
                      <td className={`${NQ_TABLE.td} font-medium text-slate-900`}>{e.label}</td>
                      <td className={NQ_TABLE.td}>{p.showPriceDetail ? "Manual quotation price" : "Manually priced by the Estimator"}</td>
                      {p.showPriceDetail && <>
                        <td className={NQ_TABLE.tdRight}>{fmtZar(e.unitPrice)}</td>
                        <td className={NQ_TABLE.td}><details><summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-primary">View evidence</summary><p className="whitespace-pre-wrap break-words text-slate-800">{evidenceLine([manualReasonText(e.reason), e.by, e.at ? `at ${formatSast(e.at)}` : undefined])}</p></details></td>
                      </>}
                    </tr>
                  ))}
                  {(p.costOverrides ?? []).map((o) => (
                    <tr key={`c:${o.label}`} className={NQ_TABLE.row}>
                      <td className={`${NQ_TABLE.td} font-medium text-slate-900`}>{o.label}</td><td className={NQ_TABLE.td}>Cost override</td>
                      <td className={NQ_TABLE.tdRight}>—</td>
                      <td className={NQ_TABLE.td}><details><summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-primary">View evidence</summary><p className="whitespace-pre-wrap break-words text-slate-800">{evidenceLine([`Cost override ${fmtCents(o.costCents)}`, o.reason.trim(), o.by])}</p></details></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      {p.largestLines && p.largestLines.length > 0 && (
        <div className="mt-4 border-t border-slate-200 pt-3" data-testid="largest-lines">
          <h3 className="text-sm font-semibold text-slate-900">Largest lines (ex VAT)</h3>
          <div className={`mt-2 ${NQ_TABLE.wrap}`}>
            <table className={NQ_TABLE.table}>
              <thead><tr className={NQ_TABLE.head}><th scope="col" className={NQ_TABLE.th}>Item</th><th scope="col" className={NQ_TABLE.thRight}>Amount</th></tr></thead>
              <tbody>{p.largestLines.map((l) => <tr key={l.label} className={NQ_TABLE.row}><td className={NQ_TABLE.td}>{l.label}</td><td className={`${NQ_TABLE.tdRight} font-semibold`}>{fmtZar(l.amount)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}
    </Section>
  );
}

/** A labelled disclosure with a one-line summary, closed by default unless something in it needs attention. Its content stays MOUNTED when closed (so the requests it makes are unchanged). */
export function Disclosure({ title, summary, attention = false, forceOpen = false, testId, children }: { title: string; summary: string; attention?: boolean; /** Open without the amber attention styling (the primary workspace of the step). */ forceOpen?: boolean; testId: string; children: React.ReactNode }) {
  return (
    <details className="rounded-lg border border-slate-200 bg-white p-3" open={attention || forceOpen || undefined} data-testid={testId}>
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-semibold text-slate-900">{title}</span>
        <span className={`text-xs ${attention ? "font-semibold text-amber-900" : "text-slate-700"}`}>{summary}</span>
      </summary>
      <div className="mt-3 space-y-6">{children}</div>
    </details>
  );
}
