"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { DetailList } from "@/components/ui/DetailList";
import { NQ_TABLE, Section, ValueRows } from "@/components/ui/Section";
import { rand } from "./phase-ux-format";

// PHASE 1 FOR SOMEONE WHO DOES NOT OWN IT (the Estimator or Manager): a concise READ-ONLY summary of what the Rep configured. It never renders the Rep's editable customer, equipment or quantity forms, and it
// shows only customer-facing selling amounts: no supplier cost, rate, freight, margin or internal evidence is passed in.
export interface Phase1Line { key: string; label: string; sku: string | null; quantity: number | null; unitPrice: number | null; amountExVat: number | null; note?: string }
export interface Phase1Charge { label: string; amountExVat: number }

export function ReadOnlyPhase1({ owner, statusLine, customer, contact, site, rooms, extras, lines, charges, totals, nextLabel, onNext, moreDetail, heading, waitingNote, compact, primary }: {
  /** The status strip under the header already says where it is and who acts next: drop the repeated status sentences and lead with the read-only summary and its one primary amount. */
  compact?: boolean; primary?: { label: string; value: string; note?: string };
  /** Replaces the default read-only heading (the Rep, who owns this phase, reads "With the Estimator"). */
  heading?: string; waitingNote?: string;
  owner: string; statusLine: string; customer: string; contact: string | null; site: string; rooms: number; extras: string[]; lines: Phase1Line[]; charges: Phase1Charge[];
  totals: { exVat: number | null; vat: number | null; incVat: number | null }; nextLabel: string | null; onNext?: () => void; moreDetail?: ReactNode;
}) {
  return (
    <div className="mt-4 space-y-4" data-testid="phase1-readonly">
      <Section title={compact ? "What was submitted (read-only)" : heading ?? "Phase 1 · Configure & Submit · read-only"}>
        {compact ? (
          <>
            {primary && <div data-testid="primary-amount"><p className="text-sm text-slate-700">{primary.label}</p><p className="mt-0.5 text-3xl font-bold tabular-nums text-slate-900" data-testid="primary-amount-value">{primary.value}</p>{primary.note && <p className="mt-0.5 text-sm text-slate-700">{primary.note}</p>}</div>}
            <p className="mt-1 text-sm text-slate-700" data-testid="phase1-status">This phase belongs to {owner}. You can see what was configured, not change it.</p>
          </>
        ) : (<>
        <p className="text-base font-semibold text-slate-900" data-testid="phase1-status">{statusLine}</p>
        <p className="mt-1 text-sm text-slate-700">{waitingNote ?? `This phase belongs to ${owner}. You can see what was configured, not change it.`}</p></>)}
        {nextLabel && onNext && <div className="mt-3"><Button type="button" className="min-h-11" onClick={onNext} data-testid="phase1-next">{nextLabel}</Button></div>}
      </Section>

      <div className="flex flex-wrap items-start gap-4">
        <Section title={<>Included products <span className="font-medium text-slate-600">· {lines.length} line{lines.length === 1 ? "" : "s"}</span></>} headingLevel={3} className="flex-[1_1_28rem]" bodyClassName="p-0">
          <div className={NQ_TABLE.wrap}>
            <table className={`${NQ_TABLE.table} min-w-[34rem]`} data-testid="phase1-lines">
              <thead><tr className={NQ_TABLE.head}><th scope="col" className={NQ_TABLE.th}>Product</th><th scope="col" className={NQ_TABLE.thRight}>Quantity</th><th scope="col" className={NQ_TABLE.thRight}>Unit (ex VAT)</th><th scope="col" className={NQ_TABLE.thRight}>Amount (ex VAT)</th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key} className={NQ_TABLE.row}>
                    <td className={NQ_TABLE.td}><span className="font-semibold text-slate-900">{l.label}</span>{l.sku && <span className="ml-2 text-xs text-slate-600">{l.sku}</span>}{l.note && <span className="block text-xs text-slate-700">{l.note}</span>}</td>
                    <td className={`${NQ_TABLE.tdRight} whitespace-nowrap`}>{l.quantity == null ? "—" : l.quantity.toLocaleString("en-US")}</td>
                    <td className={`${NQ_TABLE.tdRight} whitespace-nowrap`}>{l.unitPrice == null ? "—" : rand(l.unitPrice)}</td>
                    <td className={`${NQ_TABLE.tdRight} whitespace-nowrap font-semibold`}>{l.amountExVat == null ? <span className="font-medium text-amber-900">Not yet priced</span> : rand(l.amountExVat)}</td>
                  </tr>
                ))}
                {charges.map((c) => (
                  <tr key={c.label} className={`${NQ_TABLE.row} bg-slate-50`}><td className={`${NQ_TABLE.td} text-slate-800`} colSpan={3}>{c.label}</td><td className={`${NQ_TABLE.tdRight} whitespace-nowrap`}>{rand(c.amountExVat)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <aside className="min-w-0 flex-[1_1_17rem] space-y-4">
          <Section title="Customer and site" headingLevel={3}>
            <DetailList labelWidth="7rem" rows={[
              { label: "Customer", value: <span data-testid="phase1-customer">{customer || "—"}</span> },
              { label: "Contact", value: contact },
              { label: "Site", value: site || "—" },
              { label: "Rooms", value: rooms },
              { label: "Optional extras", value: extras.length > 0 ? extras.join(", ") : null },
            ]} />
          </Section>
          <Section title="Selling amounts" headingLevel={3}>
            <ValueRows rows={[
              { label: "Total ex VAT", value: <span data-testid="phase1-total-ex">{totals.exVat == null ? "—" : rand(totals.exVat)}</span>, strong: true },
              { label: "VAT 15%", value: totals.vat == null ? "—" : rand(totals.vat) },
              { label: "Total inc VAT", value: totals.incVat == null ? "—" : rand(totals.incVat), strong: true },
            ]} />
          </Section>
        </aside>
      </div>

      {moreDetail && <details className="rounded-xl border border-slate-200 bg-white px-4 py-1" data-testid="phase1-more"><summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Full submission detail (read-only)</summary><div className="pb-3">{moreDetail}</div></details>}
    </div>
  );
}
